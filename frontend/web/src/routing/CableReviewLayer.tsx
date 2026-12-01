import { useMemo } from "react";
import { projectReviewPoint, reviewConnector, visibleLine, type Viewport } from "./cableReviewProjection";
import { RouteStroke, routeDetailScale, routeInkScale } from "./RouteStroke";
import { focusedRouteGroups } from "./rackPairRoutes";
import {OverviewStrokes,type OverviewStroke} from "./OverviewStrokes";
import type { ConceptualLayout } from "./conceptualLayout";
import type { CableClass, CableReview, ResolvedLayout, ReviewGroup, Tier } from "./types";
import { filterSummaryGroups, type RoutingSummaryFilter, type CableTypeFilter } from "./routingSummaryFilter";

function countByCableClass(groups: Iterable<ReviewGroup | undefined>) {
  const counts = new Map<CableClass, number>();
  for (const group of groups) {
    if (!group?.cable_class) continue;
    const kind = group.cable_class;
    counts.set(kind, (counts.get(kind) ?? 0) + group.count);
  }
  return counts;
}

export function CableReviewLayer({data, view, review, scale, selectedGroupUid, selectedSegmentId = null, onAttachment, tiers, focusedPairKey = null, viewport, selectedCabinetUids, selectionGroupUids = null, summaryFilter = null, cableTypeFilter = null}: {
  data: ResolvedLayout; view: ConceptualLayout; review: CableReview; scale: number; selectedGroupUid: string | null; selectedSegmentId?: string | null;
  onAttachment: (uid: string) => void;
  tiers?: Set<Tier>; focusedPairKey?: string | null; viewport?: Viewport;
  selectedCabinetUids?: ReadonlySet<string>;
  selectionGroupUids?: ReadonlySet<string> | null;
  summaryFilter?: RoutingSummaryFilter | null;
  cableTypeFilter?: CableTypeFilter | null;
}) {
  const focused = focusedRouteGroups(review.groups, selectedGroupUid, focusedPairKey, selectedCabinetUids, selectionGroupUids, summaryFilter,cableTypeFilter);
  // An empty set means a selected pathway has no cables; null means no pathway focus.
  const specificFocus = Boolean(selectedGroupUid || focusedPairKey || selectedCabinetUids?.size || selectionGroupUids != null);
  const hasFocus = specificFocus || Boolean(summaryFilter || cableTypeFilter);
  const typeGroupUids = useMemo(()=>cableTypeFilter ? new Set(filterSummaryGroups(review.groups,null,cableTypeFilter).map(g=>g.uid)) : null, [review.groups,cableTypeFilter]);
  const focusedUids = new Set(focused.map(g=>g.uid));
  const groupsByUid = useMemo(()=>new Map(review.groups.map(g=>[g.uid,g])),[review.groups]);
  const loadCableCounts = useMemo(() => new Map(review.loads.map(load => [load.id,
    countByCableClass(load.group_uids.map(uid => groupsByUid.get(uid))),
  ])), [review.loads, groupsByUid]);
  const attachmentGroups = useMemo(()=>{
    const byAttachment = new Map<string, {uid: string; tier: Tier; groups: ReviewGroup[]}>();
    for (const group of review.groups) if (group.route) for (const [uid, tier] of [[group.source_cabinet_uid,group.start_tier ?? 1],[group.destination_cabinet_uid,group.end_tier ?? 1]] as const) {
      const key = `${uid}:${tier}`;
      if (!byAttachment.has(key)) byAttachment.set(key,{uid,tier,groups:[]});
      byAttachment.get(key)!.groups.push(group);
    }
    return [...byAttachment.values()];
  }, [review]);
  const detail = routeDetailScale(scale);
  const compact=scale<.16;
  const overview:OverviewStroke[]=[];
  const cabinetTargets = new Set<string>();
  const offsetPoint = (p: {x: number; y: number}, tier: Tier | null) => {const offset = tier ? (tier - 2) * 4 * routeInkScale(scale) / scale : 0; return {x: p.x + offset, y: p.y + offset};};
  return <g className="actual-cable-review-layer" aria-label="Provisional routes for actual inventory cables">
    {review.loads.map(load => {
      if (typeGroupUids && !load.group_uids.some(uid=>typeGroupUids.has(uid))) return null;
      if (tiers && (load.tier ? !tiers.has(load.tier) : load.lower_tier && load.upper_tier && !tiers.has(load.lower_tier) && !tiers.has(load.upper_tier))) return null;
      const rawA = projectReviewPoint(data, view, load.source), rawB = projectReviewPoint(data, view, load.target);
      if (!rawA || !rawB || !visibleLine(rawA,rawB,viewport)) return null;
      const a = load.edge_type === "RACK_TRAY" ? rawA : offsetPoint(rawA,load.tier);
      const b = load.edge_type === "RACK_TRAY" ? rawB : offsetPoint(rawB,load.tier);
      const active = hasFocus ? load.group_uids.filter(uid=>focusedUids.has(uid)).map(uid=>groupsByUid.get(uid)!) : [];
      const muted = hasFocus && !active.length;
      const filteredCounts = hasFocus ? countByCableClass(active) : null;
      const classes = filteredCounts ? [...filteredCounts.keys()] : load.cable_classes;
      const stroke = {a,b,tier:load.tier??undefined,cableClasses:classes,cableCounts:filteredCounts ?? loadCableCounts.get(load.id),selected:specificFocus?!muted:selectedSegmentId===load.segment_id};
      if(compact && load.edge_type!=="VERTICAL"){
        overview.push({...stroke,muted});
        return null;
      }
      return <g key={load.id} pointerEvents="none" data-route-muted={muted || undefined} opacity={muted ? .35 : 1}>
        {load.edge_type === "VERTICAL" ? <g><circle cx={a.x} cy={a.y} r={4*detail/scale} fill="#fff" stroke={muted ? "#94a3b8" : "#7855a1"} vectorEffect="non-scaling-stroke" />{(scale >= .8 || specificFocus && active.length > 0) && <text x={a.x+8/scale} y={a.y-6/scale} fontSize={10/scale}>T{load.lower_tier} ↕ T{load.upper_tier}</text>}</g> : <RouteStroke {...stroke} scale={scale} />}
        <title>{`${load.cable_count.toLocaleString()} actual cables · ${load.group_uids.length} type/rack-pair groups · ${load.tier ? `Tier ${load.tier}` : `Tier ${load.lower_tier} ↕ ${load.upper_tier}`}`}</title>
      </g>;
    })}
    {attachmentGroups.map(({uid,tier,groups}) => {
      if (typeGroupUids && !groups.some(group=>typeGroupUids.has(group.uid))) return null;
      if (tiers && !tiers.has(tier)) return null;
      const first = groups[0]; if (!first?.route) return null;
      const point = first.source_cabinet_uid === uid ? first.route.points[0] : first.route.points.at(-1)!;
      const connector = reviewConnector(data, view, uid, point); if (!connector || !visibleLine(connector.a,connector.b,viewport)) return null;
      const interactive = !cabinetTargets.has(uid); cabinetTargets.add(uid);
      connector.b = offsetPoint(connector.b,tier);
      const active = groups.filter(g=>focusedUids.has(g.uid));
      const muted = hasFocus && !active.length;
      const cableCounts = countByCableClass(hasFocus ? active : groups);
      const stroke = {...connector,tier,cableClasses:[...cableCounts.keys()],cableCounts};
      if(compact)overview.push({...stroke,muted});
      if(compact && !interactive)return null;
      return <g key={`${uid}:${tier}`} data-route-muted={muted || undefined} opacity={muted ? .35 : 1}>
        {!compact && <g pointerEvents="none"><RouteStroke {...stroke} scale={scale} /></g>}
        {interactive && <g role="button" tabIndex={0} data-selectable="true" aria-label={`Inspect actual cable attachment ${data.cabinets.find(c => c.cabinet_uid === uid)?.cabinet_id}`}
          onClick={e=>{e.stopPropagation();onAttachment(uid);}} onKeyDown={e=>{if(e.key === "Enter" || e.key === " "){e.preventDefault();e.stopPropagation();onAttachment(uid);}}}>
          <rect x={Math.min(connector.a.x,connector.b.x)-8/scale} y={Math.min(connector.a.y,connector.b.y)-8/scale} width={Math.abs(connector.a.x-connector.b.x)+16/scale} height={Math.abs(connector.a.y-connector.b.y)+16/scale} fill="transparent" />
        </g>}
        <title>Schematic cabinet takeoff · actual cable members · no measured drop length</title>
      </g>;
    })}
    {compact && <OverviewStrokes strokes={overview} scale={scale} />}
  </g>;
}
