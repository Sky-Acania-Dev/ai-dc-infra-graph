import type { ManualRouteEngine } from "./manualRouteEngine";
import type { ManualDraft, PlanningSegment, ReviewGroup, ReviewPath, ReviewPoint, Tier } from "./types";

export const MAX_MANUAL_GROUPS = 200;
export const MAX_SHARED_SEGMENTS = 8;
const ALTERNATIVES = 12;
export type RequiredRouteSegment = {id: string; label: string; segmentIds: string[]; tier: Tier | null; opening?: boolean};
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

/** A bounded set of local A* alternatives joins the required segments in either travel direction.
 * Every returned route uses the group's own endpoints and is checked for loops and physical openings.
 */
export function planSharedRoute(engine: ManualRouteEngine, group: ReviewGroup, base: ManualDraft, required: RequiredRouteSegment[]): SharedRouteResult {
  if (required.length > MAX_SHARED_SEGMENTS) throw new Error(`Use at most ${MAX_SHARED_SEGMENTS} shared segments per batch.`);
  const draft: ManualDraft = {...base,ids:[],checkpoints:[]};
  const {start,end} = engine.validate(group,draft);
  const goal = engine.nodes.get(end)!;
  const choices = (item: RequiredRouteSegment) => item.segmentIds.map(id=>engine.edges.get(id))
    .filter((e): e is PlanningSegment=>Boolean(e && (item.tier == null || e.source.tier === item.tier && e.target.tier === item.tier)));
  if (required.some(item=>!choices(item).length)) throw new Error("A required segment is unavailable on the chosen tier.");
  if (new Set(required.map(item=>item.id)).size !== required.length) throw new Error("Select each required segment once.");
  const results: SharedRouteResult[] = [];
  const orders = required.length > 1 ? [required,[...required].reverse()] : [required];
  for (const [orderIndex,order] of orders.entries()) {
    let candidates = [draft];
    for (const [index,item] of order.entries()) {
      const next: Array<{draft: ManualDraft; path: ReviewPath}> = [];
      const futureEdges = new Set(order.slice(index+1).flatMap(c=>c.segmentIds));
      for (const prefix of candidates) {
        const {current,visited} = engine.validate(group,prefix);
        if (current === end) continue;
        for (const edge of choices(item)) for (const [entry,exit] of [[key(edge.source),key(edge.target)],[key(edge.target),key(edge.source)]]) {
          if (entry === end || visited.has(exit) || visited.has(entry) && entry !== current) continue;
          const forbidden = new Set(visited);
          forbidden.delete(current); forbidden.add(exit); forbidden.add(end);
          const bridge = engine.shortest(current,entry,forbidden,new Set([...futureEdges,edge.id]));
          if (!bridge) continue;
          const updated = {...prefix,ids:[...prefix.ids,...bridge.load_ids,edge.id]};
          engine.validate(group,updated);
          next.push({draft:updated,path:engine.path(start,updated.ids)});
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
      results.push({draft:complete,path:engine.path(start,complete.ids),reversed:orderIndex === 1});
    }
  }
  results.sort((a,b)=>comparePaths(a.path,b.path));
  if (!results.length) throw new Error("No loop-free route found through every required segment. Adjust their order or tiers and check physical openings.");
  return results[0];
}

export function validatedBatchGroups(engine: ManualRouteEngine, groups: ReviewGroup[], drafts: Record<string, ManualDraft>, versions: Record<string,string|null>) {
  if (!groups.length || groups.length > MAX_MANUAL_GROUPS || new Set(groups.map(g=>g.uid)).size !== groups.length)
    throw new Error(`Select 1–${MAX_MANUAL_GROUPS} distinct cable groups.`);
  return groups.map(group=>{
    const draft=drafts[group.uid];
    if (!draft || !engine.isComplete(group,draft)) throw new Error("Complete every selected group's own route before saving.");
    if (!(group.uid in versions)) throw new Error("A selected group's route version is missing. Restart the editor.");
    return {group_uid:group.uid,expected_version:versions[group.uid],segment_ids:[...draft.ids],start_tier:draft.startTier,end_tier:draft.endTier};
  });
}
