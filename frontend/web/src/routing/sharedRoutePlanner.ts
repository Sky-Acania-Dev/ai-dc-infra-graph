import type { ManualRouteEngine } from "./manualRouteEngine";
import type { ManualDraft, PlanningSegment, ReviewGroup, ReviewPath, ReviewPoint, Tier, RouteManeuver } from "./types";
import {parseInches} from "./dimensions.ts";

export const MAX_MANUAL_GROUPS = 200;
export const MAX_SHARED_SEGMENTS = 8;
const ALTERNATIVES = 12;
export type RouteStopKind="VIA"|RouteManeuver["kind"];
export type RequiredRouteSegment = {id: string; label: string; segmentIds: string[]; tier: Tier | null; opening?: boolean;kind?:RouteStopKind;position?:string;extraLength?:string;notes?:string};
export type SharedRouteResult = {draft: ManualDraft; path: ReviewPath; reversed: boolean};
const key = (p: ReviewPoint) => JSON.stringify([p.x_in, p.y_in, p.tier]);
const compareIds = (a: string[], b: string[]) => {
  for (let i=0; i<Math.min(a.length,b.length); i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return a.length-b.length;
};
const comparePaths = (a: ReviewPath, b: ReviewPath) => a.vertical_transition_count-b.vertical_transition_count ||
  a.planar_length_in-b.planar_length_in || a.load_ids.length-b.load_ids.length || compareIds(a.load_ids,b.load_ids);

export function requiredRouteSegment(engine: ManualRouteEngine, ids: string[]): RequiredRouteSegment {
  const segmentIds = [...new Set(ids)].sort();
  const edges = segmentIds.map(id=>engine.edges.get(id));
  if (!edges.length || edges.some(e=>!e)) throw new Error("This pathway is unavailable. Reload the cable review.");
  return {id:segmentIds.join("|"),label:edges[0]!.label,segmentIds,tier:null,opening:edges[0]!.edge_type === "VERTICAL"};
}

export function sharedRouteCacheKey(group:ReviewGroup,base:ManualDraft,required:RequiredRouteSegment[]) {
  return JSON.stringify([group.source_cabinet_uid,group.destination_cabinet_uid,base.startTier,base.endTier,base.routeBasis??'CURRENT',
    ...(!required.length&&base.routeBasis!=='SHORTEST'?[group.route?.load_ids,group.route?.maneuvers]:[])]);
}

/** An explicit local reset keeps each group's chosen tiers and discards its previous route intent. */
export function shortestRouteDrafts(groups:ReviewGroup[],drafts:Record<string,ManualDraft>):Record<string,ManualDraft> {
  return Object.fromEntries(groups.map(group=>[group.uid,{ids:[],checkpoints:[],maneuvers:[],routeBasis:'SHORTEST',
    startTier:drafts[group.uid]?.startTier??group.start_tier??1,endTier:drafts[group.uid]?.endTier??group.end_tier??1}]));
}

/** Tier-only edits retain the current physical chain where the selected layer supports it. */
export function planTierOnlyRoute(engine:ManualRouteEngine,group:ReviewGroup,base:ManualDraft):SharedRouteResult {
  const old=base.routeBasis==='SHORTEST'?null:group.route;
  let ids:string[]|null=null,stops=old?.maneuvers??[];
  if(old?.points[0].tier===base.startTier&&old.points.at(-1)?.tier===base.endTier)ids=[...old.load_ids];
  else if(old&&base.startTier===base.endTier) {
    ids=[];const mapped=new Map<number,number>();
    for(const [index,id] of old.load_ids.entries()) {
      const edge=engine.edges.get(id);
      if(!edge){ids=null;break;}
      if(edge.edge_type==='VERTICAL')continue;
      const same=(a:ReviewPoint,b:ReviewPoint)=>a.x_in===b.x_in&&a.y_in===b.y_in;
      const match=[...engine.edges.values()].find(e=>e.tier===base.startTier&&e.edge_type!=='VERTICAL'&&e.segment_id===edge.segment_id&&
        (same(e.source,edge.source)&&same(e.target,edge.target)||same(e.source,edge.target)&&same(e.target,edge.source)));
      if(!match){ids=null;break;}ids.push(match.id);mapped.set(index,ids.length-1);
    }
    stops=stops.map(stop=>({...stop,after_edge_index:mapped.get(stop.after_edge_index)??-1,tier:base.startTier}));
  }
  if(ids){const draft={...base,ids,checkpoints:[0],...(stops.length?{maneuvers:stops}:{})};try{if(engine.isComplete(group,draft))return {draft,path:engine.path(engine.endpoint(group.source_cabinet_uid,base.startTier)!,ids,"MANUAL",stops),reversed:false};}catch{/* Validate a fresh proposal below. */}}
  if(old?.maneuvers?.length)throw new Error("The current maneuver route cannot use these endpoint tiers unchanged. Rebuild its explicit stops on available tiers before saving.");
  const draft={...base,ids:[],checkpoints:[],maneuvers:[]},preview=engine.preview(group,draft);
  if(!preview.suggestion)throw new Error("No route connects the selected endpoint tiers. Check enabled pathways and openings.");
  const complete={...draft,ids:preview.suggestion.load_ids,checkpoints:[0]};
  if(!engine.isComplete(group,complete))throw new Error("Complete the tier-only route before saving.");
  return {draft:complete,path:engine.path(engine.endpoint(group.source_cabinet_uid,base.startTier)!,complete.ids),reversed:false};
}

function maneuver(item:RequiredRouteSegment,index:number,edge:PlanningSegment):RouteManeuver {
  const axis=edge.source.x_in!==edge.target.x_in?'x_in':'y_in';
  return {uid:item.id.slice(0,300),after_edge_index:index,kind:item.kind as RouteManeuver['kind'],
    position_in:item.position?.trim()?parseInches(item.position):null,extra_length_in:item.extraLength?.trim()?parseInches(item.extraLength):null,notes:item.notes??'',
    host_start_in:edge.edge_type==='RACK_TRAY'?0:Math.min(edge.source[axis],edge.target[axis]),
    host_end_in:edge.edge_type==='RACK_TRAY'?edge.planar_length_in:Math.max(edge.source[axis],edge.target[axis]),label:edge.label,tier:edge.tier!};
}

/** A bounded set of local A* alternatives joins the required segments in either travel direction.
 * Every returned route uses the group's own endpoints and is checked for loops and physical openings.
 */
export function planSharedRoute(engine: ManualRouteEngine, group: ReviewGroup, base: ManualDraft, required: RequiredRouteSegment[]): SharedRouteResult {
  if (required.length > MAX_SHARED_SEGMENTS) throw new Error(`Use at most ${MAX_SHARED_SEGMENTS} shared segments per batch.`);
  if(!required.length)return planTierOnlyRoute(engine,group,base);
  const draft: ManualDraft = {...base,ids:[],checkpoints:[],maneuvers:[]};
  const {start,end} = engine.validate(group,draft);
  const goal = engine.nodes.get(end)!;
  const choices = (item: RequiredRouteSegment) => item.segmentIds.map(id=>engine.edges.get(id))
    .filter((e): e is PlanningSegment=>Boolean(e && (item.tier == null || e.source.tier === item.tier && e.target.tier === item.tier)));
  if (required.some(item=>!choices(item).length)) throw new Error("A required segment is unavailable on the chosen tier.");
  if (new Set(required.map(item=>item.id)).size !== required.length) throw new Error("Select each required segment once.");
  const hasManeuvers=required.some(item=>item.kind&&item.kind!=='VIA');
  if(required.some(item=>item.opening&&item.kind&&item.kind!=='VIA'))throw new Error("An opening cannot host a U-turn or slack storage.");
  const results: SharedRouteResult[] = [];
  const orders = required.length > 1 && !hasManeuvers ? [required,[...required].reverse()] : [required];
  for (const [orderIndex,order] of orders.entries()) {
    let candidates = [draft];
    for (const [index,item] of order.entries()) {
      const next: Array<{draft: ManualDraft; path: ReviewPath}> = [];
      const futureEdges = new Set(hasManeuvers?[]:order.slice(index+1).flatMap(c=>c.segmentIds));
      for (const prefix of candidates) {
        const {current,visited} = engine.validate(group,prefix);
        if (current === end) continue;
        for (const edge of choices(item)) for (const [entry,exit] of [[key(edge.source),key(edge.target)],[key(edge.target),key(edge.source)]]) {
          if (entry === end || item.kind!=='U_TURN'&&visited.has(exit) || visited.has(entry) && entry !== current) continue;
          const forbidden = new Set(visited);
          forbidden.delete(current); forbidden.add(exit); forbidden.add(end);
          const bridge = engine.shortest(current,entry,forbidden,new Set([...futureEdges,edge.id]));
          if (!bridge) continue;
          const ids=[...prefix.ids,...bridge.load_ids,edge.id],stops=[...(prefix.maneuvers??[])];
          if(item.kind&&item.kind!=='VIA')stops.push(maneuver(item,ids.length-1,edge));
          if(item.kind==='U_TURN')ids.push(edge.id);
          const updated = {...prefix,ids,maneuvers:stops};
          try{engine.validate(group,updated);}catch{continue;}
          next.push({draft:updated,path:engine.path(start,updated.ids,"MANUAL",stops)});
        }
      }
      // Include distance to the destination when retaining alternatives, rather than
      // committing each group to whichever entry endpoint happens to be closest.
      const estimate = (path: ReviewPath) => {
        const point=path.points.at(-1)!;
        return [path.vertical_transition_count+Math.abs(point.tier-goal.tier),
          path.planar_length_in+Math.abs(point.x_in-goal.x_in)+Math.abs(point.y_in-goal.y_in)];
      };
      next.sort((a,b)=>{const x=estimate(a.path),y=estimate(b.path);return x[0]-y[0] || x[1]-y[1] || comparePaths(a.path,b.path);});
      const unique = new Set<string>();
      candidates = next.filter(c=>{const id=JSON.stringify(c.draft.ids);if(unique.has(id))return false;unique.add(id);return true;})
        .slice(0,ALTERNATIVES).map(c=>c.draft);
      if (!candidates.length) break;
    }
    for (const prefix of candidates) {
      const {current,visited} = engine.validate(group,prefix);
      const forbidden = new Set(visited); forbidden.delete(current);
      const suffix = engine.shortest(current,end,forbidden);
      if (!suffix) continue;
      const complete = {...prefix,ids:[...prefix.ids,...suffix.load_ids],checkpoints:[0]};
      if (!engine.isComplete(group,complete)) continue;
      results.push({draft:complete,path:engine.path(start,complete.ids,"MANUAL",complete.maneuvers),reversed:orderIndex === 1});
    }
  }
  results.sort((a,b)=>comparePaths(a.path,b.path));
  if (!results.length) throw new Error("No loop-free route found through every required segment and explicit U-turn. Adjust the stop order or tiers and check physical openings.");
  return results[0];
}

export function validatedBatchGroups(engine: ManualRouteEngine, groups: ReviewGroup[], drafts: Record<string, ManualDraft>, versions: Record<string,string|null>) {
  if (!groups.length || groups.length > MAX_MANUAL_GROUPS || new Set(groups.map(g=>g.uid)).size !== groups.length)
    throw new Error(`Select 1–${MAX_MANUAL_GROUPS} distinct cable groups.`);
  return groups.map(group=>{
    const draft=drafts[group.uid];
    if (!draft || !engine.isComplete(group,draft)) throw new Error("Complete every selected group's own route before saving.");
    if (!(group.uid in versions)) throw new Error("A selected group's route version is missing. Restart the editor.");
    return {group_uid:group.uid,expected_version:versions[group.uid],segment_ids:[...draft.ids],start_tier:draft.startTier,end_tier:draft.endTier,
      ...(draft.maneuvers?.length?{maneuvers:draft.maneuvers.map(({uid,after_edge_index,kind,position_in,extra_length_in,notes,host_start_in,host_end_in})=>({uid,after_edge_index,kind,position_in,extra_length_in,notes,host_start_in,host_end_in}))}:{})};
  });
}
