import {hydrateReviewGroup,type IndexedGroup,type IndexedReview} from "./reviewEncoding.ts";
import type {CableReview} from "./types";

type Summary=Omit<IndexedReview,"groups"|"loads"|"planning_segments"|"cables"|"cabinet_uids">;
export type ReviewChanges={encoding:"review-changes-v1";base_review_revision:string;review_revision:string;topology_revision:string;group_count:number;segment_count:number;
  group_updates:Array<{index:number;value:IndexedGroup}>;load_updates:Array<{edge_index:number;value:IndexedReview["loads"][number]|null}>;summary:Summary};
export type ReviewMutationWire={updated_group_uids:string[]}&({review:CableReview|IndexedReview;review_patch?:never}|{review?:never;review_patch:ReviewChanges});
export type ReviewMutationResult={updated_group_uids:string[]}&({review:CableReview;review_patch?:never}|{review?:never;review_patch:ReviewChanges});

const validIndex=(index:number,length:number)=>Number.isInteger(index)&&index>=0&&index<length;

/** Apply against exactly the reviewed snapshot; retain unchanged graph/group/load objects. */
export function applyReviewChanges(review:CableReview|null,patch:ReviewChanges):CableReview {
  if(!review||!review.review_revision||!patch.base_review_revision||typeof patch.review_revision!=='string'||!patch.review_revision
    ||patch.encoding!=="review-changes-v1"||patch.base_review_revision!==review.review_revision
    ||patch.topology_revision!==review.topology_revision||patch.group_count!==review.groups.length||patch.segment_count!==review.planning_segments.length
    ||patch.summary.review_revision!==patch.review_revision||patch.summary.topology_revision!==patch.topology_revision)
    throw new Error("The cable review changed while saving. Reload current routes before applying these updates.");
  const groups=[...review.groups],changed=new Set<number>(),affected=new Set<string>();
  for(const {index,value} of patch.group_updates) {
    if(!validIndex(index,groups.length)||changed.has(index)||value.uid!==groups[index].uid)throw new Error("Invalid cable group update.");
    changed.add(index);
    for(const id of groups[index].route?.load_ids??[])affected.add(id);
    groups[index]=hydrateReviewGroup(value,review.planning_segments);
    for(const id of groups[index].route?.load_ids??[])affected.add(id);
  }
  const loads=new Map(review.loads.map(load=>[load.id,load])),updatedEdges=new Set<number>();
  for(const {edge_index,value} of patch.load_updates) {
    if(!validIndex(edge_index,review.planning_segments.length)||updatedEdges.has(edge_index))throw new Error("Invalid pathway membership update.");
    updatedEdges.add(edge_index);
    const edge=review.planning_segments[edge_index];
    if(value===null){loads.delete(edge.id);continue;}
    if(value.edge_index!==edge_index||new Set(value.group_indices).size!==value.group_indices.length
      ||value.group_indices.some(i=>!validIndex(i,groups.length))||!Number.isSafeInteger(value.cable_count)||value.cable_count<0
      ||value.cable_count!==value.group_indices.reduce((sum,i)=>sum+groups[i].count,0))throw new Error("Invalid cable counts in pathway membership update.");
    loads.set(edge.id,{...edge,group_uids:value.group_indices.map(i=>groups[i].uid),cable_classes:value.cable_classes,cable_count:value.cable_count});
  }
  const memberships=new Map([...affected].map(id=>[id,new Set(loads.get(id)?.group_uids??[])]));
  for(const index of changed) {
    const group=groups[index],route=new Set(group.route?.load_ids??[]);
    for(const id of affected)if(memberships.get(id)!.has(group.uid)!==route.has(id))throw new Error("Route and pathway membership updates disagree.");
  }
  return {...review,...patch.summary,groups,loads:[...loads.values()].sort((a,b)=>a.id===b.id?0:a.id<b.id?-1:1)};
}

/** A late response never reapplies a patch over newer data or retries a successful write. */
export async function resolveReviewMutation(result:ReviewMutationResult,current:CableReview|null,fetchCurrent:()=>Promise<CableReview>):Promise<CableReview> {
  if(result.review)return result.review;
  try{return applyReviewChanges(current,result.review_patch);}catch{
    try{return await fetchCurrent();}catch{throw new Error("Changes were saved, but the cable review could not be refreshed. Reload current routes before making another edit.");}
  }
}
