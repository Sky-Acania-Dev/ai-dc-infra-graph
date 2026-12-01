import {parseInches} from "./dimensions.ts";
import type {CableReview,PlanningSegment,ReviewGroup,StorageAssignment,StorageBatch,Tier} from "./types";

export type StorageChoice={key:string;segmentId:string;label:string;tier:Tier;start:number;end:number;minimumOffset:number;maximumOffset:number};
export function storageInterval(edge:PlanningSegment):[number,number] {
  if(edge.edge_type==="RACK_TRAY")return [0,edge.planar_length_in];
  const axis=edge.source.x_in!==edge.target.x_in?"x_in":"y_in";
  return [Math.min(edge.source[axis],edge.target[axis]),Math.max(edge.source[axis],edge.target[axis])];
}
const choiceKey=(e:PlanningSegment)=>JSON.stringify([e.segment_id,e.tier]);
function mergedIntervals(values:Array<[number,number]>):Array<[number,number]> {
  const result:Array<[number,number]>=[];
  for(const [lo,hi] of values.sort((a,b)=>a[0]-b[0])) {
    const last=result.at(-1);
    if(last&&lo<=last[1])last[1]=Math.max(last[1],hi);else result.push([lo,hi]);
  }
  return result;
}

/** Only physical segments/tiers with a shared, positive-length routed interval qualify. */
export function storageChoices(review:CableReview,groups:ReviewGroup[]):StorageChoice[] {
  if(!groups.length||groups.some(g=>!g.route))return [];
  const edges=new Map(review.planning_segments.map(e=>[e.id,e]));
  const extents=new Map<string,{edge:PlanningSegment;lo:number;hi:number}>();
  for(const edge of review.planning_segments) {
    if(edge.edge_type==="VERTICAL"||!edge.tier)continue;
    const key=choiceKey(edge),[lo,hi]=storageInterval(edge),previous=extents.get(key);
    extents.set(key,{edge,lo:Math.min(previous?.lo??lo,lo),hi:Math.max(previous?.hi??hi,hi)});
  }
  const coverage=groups.map(group=>{
    const intervals=new Map<string,Array<[number,number]>>();
    for(const id of group.route!.load_ids) {
      const edge=edges.get(id);
      if(!edge||edge.edge_type==="VERTICAL"||!edge.tier)continue;
      const key=choiceKey(edge),range=storageInterval(edge);
      intervals.set(key,[...(intervals.get(key)??[]),range]);
    }
    for(const [key,ranges] of intervals)intervals.set(key,mergedIntervals(ranges));
    return intervals;
  });
  const result:StorageChoice[]=[];
  for(const [key,full] of extents) {
    const ranges=coverage.map(c=>c.get(key));
    if(ranges.some(r=>!r))continue;
    let common=ranges[0]!;
    for(const next of ranges.slice(1))common=mergedIntervals(common.flatMap(a=>next!.flatMap(b=>{
      const lo=Math.max(a[0],b[0]),hi=Math.min(a[1],b[1]);return lo<hi?[[lo,hi] as [number,number]]:[];
    })));
    for(const [lo,hi] of common)result.push({key:JSON.stringify([key,lo,hi]),segmentId:full.edge.segment_id,label:full.edge.label,tier:full.edge.tier!,start:full.lo,end:full.hi,minimumOffset:lo-full.lo,maximumOffset:hi-full.lo});
  }
  return result.sort((a,b)=>a.label.localeCompare(b.label,undefined,{numeric:true})||a.tier-b.tier||a.key.localeCompare(b.key));
}

export function storagePayload(review:CableReview,groups:ReviewGroup[],choice:StorageChoice|undefined,kind:StorageAssignment["kind"],position:string,extraLength:string,notes:string,remove=false):StorageBatch {
  if(!groups.length||groups.length>200||new Set(groups.map(g=>g.uid)).size!==groups.length)throw new Error("Select 1–200 distinct cable groups.");
  const members=groups.map(g=>({group_uid:g.uid,expected_version:g.storage_assignment?.version??null,expected_manual_version:g.manual_version}));
  const base={scope:review.scope??"pilot",topology_revision:review.topology_revision,groups:members};
  if(remove)return {...base,remove:true};
  const current=storageChoices(review,groups).find(c=>c.key===choice?.key);
  if(!current)throw new Error("Choose a segment and tier already used by every selected group.");
  const positionIn=position.trim()?parseInches(position):null,extraIn=extraLength.trim()?parseInches(extraLength):null;
  if(positionIn!==null&&(positionIn<current.minimumOffset||positionIn>current.maximumOffset))throw new Error("Position must be within the interval used by every selected group.");
  if([positionIn,extraIn].some(n=>n!==null&&n>2147483647))throw new Error("Dimension is too large.");
  if(notes.length>2000)throw new Error("Notes must contain at most 2000 characters.");
  return {...base,segment_id:current.segmentId,tier:current.tier,kind,position_in:positionIn,extra_length_in:extraIn,notes};
}
