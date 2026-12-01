import { projectReviewPoint, visibleLine, type Viewport } from "./cableReviewProjection";
import { pointLabel } from "./manualRouteEngine";
import { routeDetailScale } from "./RouteStroke";
import { tierDash } from "./TierStroke";
import type { ConceptualLayout } from "./conceptualLayout";
import type { ManualPreview, PlanningSegment, ResolvedLayout, ReviewPath, Tier } from "./types";
import { physicalPlanningTargets } from "./physicalTargets";
import type { RequiredRouteSegment } from "./sharedRoutePlanner";
import {RouteManeuverMarkers} from './RouteManeuverMarkers';

export function ManualRouteLayer({data, view, segments, preview, scale, onAppend, onSegment, onSegments, disabled, tiers, viewport, required, batchPaths = []}: {
  data: ResolvedLayout; view: ConceptualLayout; segments: PlanningSegment[]; preview: ManualPreview | null;
  scale: number; onAppend: (ids: string[]) => void; onSegment?: (id: string) => void; onSegments?: (ids:string[])=>void; disabled: boolean; tiers?: Set<Tier>;
  viewport?: Viewport;
  required?: RequiredRouteSegment[]; batchPaths?: ReviewPath[];
}) {
  const shared = required !== undefined;
  const detail = routeDetailScale(scale);
  const line = (route: ReviewPath, color: string, width: number, dash?: string) => route.points.slice(1).map((point, i) => {
    const a = projectReviewPoint(data, view, route.points[i]), b = projectReviewPoint(data, view, point);
    if (!a || !b) return null;
    return point.tier !== route.points[i].tier ? <g key={i}><circle cx={a.x} cy={a.y} r={6 / scale} fill="#fff" stroke={color} vectorEffect="non-scaling-stroke" /><text x={a.x + 8 / scale} y={a.y - 6 / scale} fontSize={10 / scale}>T{route.points[i].tier} ↕ T{point.tier}</text></g>
      : <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={width * detail} strokeDasharray={dash ?? tierDash(point.tier, width * detail)} vectorEffect="non-scaling-stroke" strokeLinecap="round" />;
  });
  const hitArea = (route: Pick<ReviewPath, "points">) => route.points.slice(1).map((p, i) => {
    const a = projectReviewPoint(data, view, route.points[i]), b = projectReviewPoint(data, view, p);
    if (!a || !b) return null;
    if (shared) {
      // Keep the hit area inside the segment's endpoints. Extending it along
      // the line lets neighboring short segments capture each other's clicks.
      const vertical=a.x === b.x,length=vertical ? Math.abs(a.y-b.y) : Math.abs(a.x-b.x),inset=Math.min(.5/scale,length/4);
      return <rect key={i} x={vertical ? a.x-9/scale : Math.min(a.x,b.x)+inset} y={vertical ? Math.min(a.y,b.y)+inset : a.y-9/scale}
        width={vertical ? 18/scale : Math.max(0,length-2*inset)} height={vertical ? Math.max(0,length-2*inset) : 18/scale} fill="transparent"/>;
    }
    return <rect key={i} x={Math.min(a.x,b.x) - 9/scale} y={Math.min(a.y,b.y) - 9/scale} width={Math.abs(a.x-b.x) + 18/scale} height={Math.abs(a.y-b.y) + 18/scale} fill="transparent" />;
  });
  const segmentDisabled = disabled || !shared && (!preview || preview.complete);
  const currentTier = preview?.prefix.points.at(-1)?.tier;
  const activeIds = new Set(preview?.prefix.load_ids);
  const batchIds = new Set(batchPaths.flatMap(path=>path.load_ids).filter(id=>!activeIds.has(id)));
  // Shared clicks specify pathways; A* uses the existing physical openings when
  // needed. Opening markers otherwise cover short pathway targets at overview scale.
  const targets=physicalPlanningTargets(shared ? segments.filter(s=>s.edge_type !== "VERTICAL") : segments,tiers);
  return <g className="manual-route-layer" aria-label="Manual route building paths">
    {shared && <g pointerEvents="none" opacity=".65" aria-label="Other proposed batch routes">{segments.filter(s=>batchIds.has(s.id)).map(s=><g key={s.id}>{line({points:[s.source,s.target]} as ReviewPath,"#06a9cc",2)}</g>)}</g>}
    {targets.map(target => {
      const segment = target.members.find(s=>s.tier === currentTier) ?? target.members[0];
      const a = projectReviewPoint(data,view,segment.source), b = projectReviewPoint(data,view,segment.target);
      if (!a || !b || !visibleLine(a,b,viewport)) return null;
      const route = {points: [segment.source, segment.target]} as ReviewPath;
      const requiredIndex = required?.findIndex(item=>target.members.some(s=>item.segmentIds.includes(s.id))) ?? -1;
      const choose = ()=>onSegments ? onSegments(target.members.map(s=>s.id)) : onSegment?.(segment.id);
      return <g key={target.id} className="manual-segment-target" data-planning-segment-id={segment.id} data-physical-pathway={target.id} role="button" tabIndex={segmentDisabled ? -1 : 0} data-selectable="true"
        aria-label={`${shared ? "Require" : "Route via"} ${segment.label}${segment.edge_type === "VERTICAL" ? ` · Tier ${segment.source.tier} ↔ Tier ${segment.target.tier}` : ""}`} aria-disabled={segmentDisabled} aria-pressed={shared ? requiredIndex >= 0 : undefined}
        onClick={event => {event.stopPropagation(); if (!segmentDisabled) choose();}}
        onKeyDown={event => {if (event.key === "Enter" || event.key === " ") {event.preventDefault(); event.stopPropagation(); if (!segmentDisabled) choose();}}}>
        <g className="manual-segment-ink" pointerEvents="none" style={requiredIndex >= 0 ? {opacity:1} : undefined}>{line(route, requiredIndex >= 0 ? "#087e80" : "#94a3b8", requiredIndex >= 0 ? 6 : 1.5)}</g>
        {hitArea(route)}
        <title>{shared ? `Add another visit to ${segment.label} for every selected group. Remove visits from the ordered stop list. No request is sent.` : `Route via ${segment.label}; local A* connects the closer reachable endpoint on an available tier. No request is sent.`}</title>
      </g>;
    })}
    {preview && <>
      <g pointerEvents="none">{preview.suggestion && line(preview.suggestion, "#06a9cc", 5, "7 6")}{line(preview.prefix, "#ed8817", 5)}</g>
      <RouteManeuverMarkers data={data} view={view} groups={[{uid:'draft',route:preview.prefix} as import('./types').ReviewGroup]} tiers={tiers??new Set<Tier>([1,2,3])} scale={scale} viewport={viewport}/>
      {!shared && preview.next_chains.map(chain => <g key={chain.id} role="button" tabIndex={disabled ? -1 : 0} data-selectable="true" aria-label={`Append ${chain.label} to ${pointLabel(chain.points.at(-1)!)}`} aria-disabled={disabled}
        onClick={event => {event.stopPropagation(); if (!disabled) onAppend(chain.load_ids);}} onKeyDown={event => {if (event.key === "Enter" || event.key === " ") {event.preventDefault(); event.stopPropagation(); if (!disabled) onAppend(chain.load_ids);}}}>
        {line(chain, "#087e80", 4)}
        {hitArea(chain)}
        <title>Append this connected chain; no request is sent</title>
      </g>)}
      <g pointerEvents="none">{[preview.prefix.points[0], ...(shared ? [] : [preview.prefix.points.at(-1)!]), preview.destination].map((p, i, points) => {const projected = projectReviewPoint(data, view, p); return projected ? <g key={i}><circle cx={projected.x} cy={projected.y} r={5/scale} fill={i === points.length-1 ? "#fff" : i === 1 ? "#ed8817" : "#087e80"} stroke="#334155" vectorEffect="non-scaling-stroke" /><text x={projected.x + 9/scale} y={projected.y - 9/scale} fontSize={10/scale} fontWeight="700">{i === 0 ? "Start" : i === points.length-1 ? "End" : "Current"} T{p.tier}</text></g> : null;})}</g>
    </>}
    {shared && <g pointerEvents="none">{targets.map(target=>{
      const indices=required.flatMap((item,index)=>target.members.some(s=>item.segmentIds.includes(s.id))?[index+1]:[]);
      if(!indices.length)return null;
      const edge=target.members[0],a=projectReviewPoint(data,view,edge.source),b=projectReviewPoint(data,view,edge.target);
      if(!a||!b)return null;
      return <g key={target.id}><circle cx={(a.x+b.x)/2} cy={(a.y+b.y)/2} r={9/scale} fill="#087e80" stroke="#fff" vectorEffect="non-scaling-stroke"/><text x={(a.x+b.x)/2} y={(a.y+b.y)/2+3.5/scale} textAnchor="middle" fontSize={(indices.length>1?8:11)/scale} fontWeight="700" fill="#fff">{indices.join(',')}</text><title>{`Ordered visits ${indices.join(', ')}`}</title></g>;
    })}</g>}
  </g>;
}
