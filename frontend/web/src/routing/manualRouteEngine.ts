import type { ManualChain, ManualDraft, ManualPreview, PlanningSegment, ReviewGroup, ReviewPath, ReviewPoint, RouteManeuver } from "./types";
import { RoutingPriorityQueue } from "./routingPriorityQueue.ts";

type Cost = {vertical: number; length: number; ids: string[]};
const key = (p: ReviewPoint) => JSON.stringify([p.x_in, p.y_in, p.tier]);
const compareIds = (a: string[], b: string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return a.length - b.length;
};
const compareCost = (a: Cost, b: Cost) => a.vertical - b.vertical || a.length - b.length || a.ids.length - b.ids.length || compareIds(a.ids, b.ids);

/** Uses only the server's enabled, tier-specific graph. No network requests during editing. */
export class ManualRouteEngine {
  readonly edges = new Map<string, PlanningSegment>();
  readonly nodes = new Map<string, ReviewPoint>();
  readonly adjacency = new Map<string, Array<{target: string; id: string}>>();
  constructor(segments: PlanningSegment[]) {
    for (const edge of segments) {
      const a = key(edge.source), b = key(edge.target);
      if (edge.planar_length_in < 0 || !Number.isInteger(edge.planar_length_in)) throw new Error("Invalid pathway length in routing graph.");
      if (edge.edge_type === "VERTICAL") {
        if (!edge.vertical_transition_uid || edge.source.x_in !== edge.target.x_in || edge.source.y_in !== edge.target.y_in || Math.abs(edge.source.tier - edge.target.tier) !== 1 || edge.planar_length_in !== 0) throw new Error("Invalid tier opening in routing graph.");
      } else {
        if (edge.source.tier !== edge.target.tier) throw new Error("A tier change requires a physical opening.");
        const dx = Math.abs(edge.source.x_in - edge.target.x_in), dy = Math.abs(edge.source.y_in - edge.target.y_in);
        if (dx && dy || edge.planar_length_in !== dx + dy) throw new Error("Invalid rectilinear pathway segment.");
      }
      this.edges.set(edge.id, edge);
      this.nodes.set(a, edge.source); this.nodes.set(b, edge.target);
      for (const [from, to] of [[a, b], [b, a]]) {
        if (!this.adjacency.has(from)) this.adjacency.set(from, []);
        this.adjacency.get(from)!.push({target: to, id: edge.id});
      }
    }
    for (const adjacent of this.adjacency.values()) adjacent.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  endpoint(cabinet: string, tier: number) {
    return [...this.nodes].find(([, p]) => p.cabinet_uid === cabinet && p.tier === tier)?.[0];
  }
  path(start: string, ids: string[], method: ReviewPath["method"] = "MANUAL", maneuvers:RouteManeuver[] = []): ReviewPath {
    const points = [this.nodes.get(start)!];
    for (const id of ids) {
      const edge = this.edges.get(id)!;
      points.push(key(edge.source) === key(points.at(-1)!) ? edge.target : edge.source);
    }
    return {method, points, load_ids: ids, segment_ids: [...new Set(ids.map(id => this.edges.get(id)!.segment_id))],
      planar_length_in: ids.reduce((sum, id) => sum + this.edges.get(id)!.planar_length_in, 0),
      vertical_transition_count: ids.filter(id => this.edges.get(id)!.edge_type === "VERTICAL").length, length_label: "Planar pathway length",
      ...(maneuvers.length?{maneuvers,extra_stored_length_in:maneuvers.reduce((n,m)=>n+(m.extra_length_in??0),0),unspecified_storage_length_count:maneuvers.filter(m=>m.extra_length_in==null).length}:{})};
  }
  shortest(start: string, end: string, forbidden: Set<string>, blockedEdges = new Set<string>()): ReviewPath | null {
    const destination = this.nodes.get(end)!;
    const heuristic = (id: string) => {const p = this.nodes.get(id)!; return Math.abs(p.x_in - destination.x_in) + Math.abs(p.y_in - destination.y_in);};
    const tierHeuristic = (id: string) => Math.abs(this.nodes.get(id)!.tier-destination.tier);
    const initial: Cost = {vertical: 0, length: 0, ids: []};
    const best = new Map<string, Cost>([[start, initial]]);
    const queue = new RoutingPriorityQueue<{node:string;cost:Cost}>((a,b)=>
      a.cost.vertical+tierHeuristic(a.node)-b.cost.vertical-tierHeuristic(b.node) ||
      a.cost.length+heuristic(a.node)-b.cost.length-heuristic(b.node) ||
      a.cost.ids.length-b.cost.ids.length || compareIds(a.cost.ids,b.cost.ids));
    queue.push({node:start,cost:initial});
    while (queue.size) {
      const {node, cost} = queue.pop();
      if (best.get(node) !== cost) continue;
      if (node === end) return this.path(start, cost.ids, "ASTAR");
      for (const {target, id} of this.adjacency.get(node) ?? []) {
        if (forbidden.has(target) || blockedEdges.has(id)) continue;
        const edge = this.edges.get(id)!;
        const candidate = {vertical: cost.vertical + Number(edge.edge_type === "VERTICAL"), length: cost.length + edge.planar_length_in, ids: [...cost.ids, id]};
        if (!best.has(target) || compareCost(candidate, best.get(target)!) < 0) {best.set(target, candidate); queue.push({node: target, cost: candidate});}
      }
    }
    return null;
  }
  connectSegment(group: ReviewGroup, draft: ManualDraft, segmentId: string) {
    const {current, end, visited} = this.validate(group, draft);
    if (current === end) throw new Error("This route is complete. Use Undo or Start over to change it.");
    const segment = this.edges.get(segmentId);
    if (!segment) throw new Error("This segment is unavailable. Reload the routing graph.");
    const candidates: Array<{draft: ManualDraft; bridge: ReviewPath; cost: Cost}> = [];
    // Approach each end without traversing the clicked edge, touching its exit first,
    // reusing the chosen prefix, or passing the cable's destination.
    for (const [entry, exit] of [[key(segment.source), key(segment.target)], [key(segment.target), key(segment.source)]]) {
      if (entry === end || visited.has(exit) || visited.has(entry) && entry !== current) continue;
      const forbidden = new Set(visited); forbidden.delete(current); forbidden.add(exit); forbidden.add(end);
      const bridge = this.shortest(current, entry, forbidden, new Set([segmentId]));
      if (!bridge) continue;
      const next = {...draft, ids: [...draft.ids, ...bridge.load_ids, segmentId], checkpoints: [...draft.checkpoints, draft.ids.length]};
      this.validate(group, next);
      candidates.push({draft: next, bridge, cost: {vertical: bridge.vertical_transition_count, length: bridge.planar_length_in, ids: bridge.load_ids}});
    }
    candidates.sort((a, b) => compareCost(a.cost, b.cost) || compareIds(a.draft.ids, b.draft.ids));
    if (!candidates.length) throw new Error("Cannot connect that segment without backtracking or passing the destination. Check enabled pathways and tier openings, or use Undo.");
    const {draft: next, bridge} = candidates[0];
    return {draft: next, bridge, segment};
  }
  connectPhysicalSegment(group: ReviewGroup, draft: ManualDraft, segmentIds: string[]) {
    const candidates = [];
    for (const id of [...new Set(segmentIds)].sort()) {
      try {
        const result = this.connectSegment(group,draft,id);
        const added = result.draft.ids.slice(draft.ids.length);
        const cost = {vertical:added.filter(e=>this.edges.get(e)!.edge_type === "VERTICAL").length,
          length:added.reduce((n,e)=>n+this.edges.get(e)!.planar_length_in,0),ids:added};
        candidates.push({...result,cost});
      } catch { /* A physical target can have a tier that is unreachable from this draft. */ }
    }
    candidates.sort((a,b)=>compareCost(a.cost,b.cost));
    if (!candidates.length) throw new Error("No visible tier of this pathway can connect without backtracking or a missing opening. Undo or choose another pathway.");
    return candidates[0];
  }
  validate(group: ReviewGroup, draft: ManualDraft) {
    const start = this.endpoint(group.source_cabinet_uid, draft.startTier), end = this.endpoint(group.destination_cabinet_uid, draft.endTier);
    if (!start || !end) throw new Error("The endpoints need enabled pathways on the selected tiers.");
    let current = start;
    const visited = new Set([start]);
    const stops=new Map<number,RouteManeuver>(),identities=new Set<string>();
    if((draft.maneuvers?.length??0)>32)throw new Error("Use at most 32 route maneuvers.");
    for(const stop of draft.maneuvers??[]) {
      const i=stop.after_edge_index,edge=this.edges.get(draft.ids[i]);
      if(!Number.isInteger(i)||i<0||!edge||stops.has(i)||edge.edge_type==='VERTICAL'||!['U_TURN','SLACK_STORAGE'].includes(stop.kind))throw new Error("Each maneuver needs a distinct horizontal route occurrence.");
      if(stop.uid&&identities.has(stop.uid))throw new Error("Use a distinct maneuver identity for every occurrence.");
      if(stop.uid)identities.add(stop.uid);
      if(stop.kind==='U_TURN'&&draft.ids[i+1]!==draft.ids[i])throw new Error("A U-turn must return along its incoming segment in the opposite direction.");
      const axis=edge.source.x_in!==edge.target.x_in?'x_in':'y_in';
      const lo=edge.edge_type==='RACK_TRAY'?0:Math.min(edge.source[axis],edge.target[axis]);
      const hi=edge.edge_type==='RACK_TRAY'?edge.planar_length_in:Math.max(edge.source[axis],edge.target[axis]);
      const a=stop.host_start_in??lo,b=stop.host_end_in??hi;
      if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||a>lo||b<hi)throw new Error("Invalid maneuver hosting interval.");
      if([stop.position_in,stop.extra_length_in].some(n=>n!=null&&(!Number.isSafeInteger(n)||n<0||n>2147483647))||stop.position_in!=null&&stop.position_in>b-a)throw new Error("Storage dimensions must be integer inches within the hosting interval.");
      if((stop.notes?.length??0)>2000)throw new Error("Storage notes must contain at most 2000 characters.");
      stops.set(i,stop);
    }
    for (const [index,id] of draft.ids.entries()) {
      if (current === end) throw new Error("The chain cannot continue beyond its destination.");
      const edge = this.edges.get(id);
      if (!edge) throw new Error("This segment is unavailable. Reload the routing graph.");
      const a = key(edge.source), b = key(edge.target);
      if (a !== current && b !== current) throw new Error("Choose a connected next segment.");
      current = a === current ? b : a;
      if (visited.has(current)&&stops.get(index)?.kind!=='U_TURN') throw new Error("A route cannot loop or backtrack without an explicit U-turn. Use Undo to change direction.");
      visited.add(current);
      if(stops.get(index)?.kind==='U_TURN'){visited.clear();visited.add(current);}
    }
    return {start, end, current, visited};
  }
  isComplete(group: ReviewGroup, draft: ManualDraft) {const result = this.validate(group, draft); return result.current === result.end;}
  preview(group: ReviewGroup, draft: ManualDraft): ManualPreview {
    const {start, end, current, visited} = this.validate(group, draft);
    const prefix = this.path(start, draft.ids,"MANUAL",draft.maneuvers), complete = current === end;
    const next_chains: ManualChain[] = [];
    if (!complete) for (const first of this.adjacency.get(current) ?? []) {
      if (visited.has(first.target)) continue;
      const ids = [first.id], walked = [current, first.target];
      let at = first.target;
      while (at !== end && this.adjacency.get(at)?.length === 2 && !this.adjacency.get(at)!.some(e => this.edges.get(e.id)!.edge_type === "VERTICAL")) {
        const next = this.adjacency.get(at)!.find(e => !visited.has(e.target) && !walked.includes(e.target));
        if (!next) break;
        ids.push(next.id); at = next.target; walked.push(at);
      }
      next_chains.push({...this.path(current, ids), id: ids.join("|"), label: this.edges.get(ids[0])!.label});
    }
    const forbidden = new Set(visited); forbidden.delete(current);
    return {prefix, complete, next_chains, suggestion: complete ? null : this.shortest(current, end, forbidden), destination: this.nodes.get(end)!};
  }
}

export function groupLabel(group: ReviewGroup, labels?: ReadonlyMap<string,string>) {return `${labels?.get(group.source_cabinet_uid) ?? group.source_cabinet_id} ↔ ${labels?.get(group.destination_cabinet_uid) ?? group.destination_cabinet_id} · ${group.cable_type} × ${group.count}`;}
export function pointLabel(point: ReviewPoint) {return `${point.passage_code ?? (point.cabinet_uid ? "Cabinet takeoff" : "Station")} · Tier ${point.tier}`;}
export function sameRackPair(a: ReviewGroup, b: ReviewGroup) {return a.source_cabinet_uid === b.source_cabinet_uid && a.destination_cabinet_uid === b.destination_cabinet_uid;}
export function emptyDraft(group: ReviewGroup): ManualDraft {return {ids: [], checkpoints: [], startTier: group.start_tier ?? 1, endTier: group.end_tier ?? 1};}
