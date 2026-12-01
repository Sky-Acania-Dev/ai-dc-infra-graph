import {useMemo} from "react";
import {formatInches} from "./dimensions";
import {projectReviewPoint,visibleLine,type Viewport} from "./cableReviewProjection";
import {storageInterval} from "./storageAssignments";
import type {ConceptualLayout} from "./conceptualLayout";
import type {CableReview,ResolvedLayout,ReviewGroup,Tier} from "./types";

/** Badges annotate the hosting interval; unspecified positions are never inferred facts. */
export function storageMarkers(review:CableReview,groups:ReviewGroup[],tiers:Set<Tier>) {
  const relevant=groups.filter(g=>g.storage_assignment?.status==="VALID"&&tiers.has(g.storage_assignment.tier));
  if(!relevant.length)return [];
  const edges=new Map(review.planning_segments.map(e=>[e.id,e]));
  const markers=new Map<string,{edge:NonNullable<ReturnType<typeof edges.get>>;fraction:number;groups:ReviewGroup[]}>();
  for(const group of relevant) {
    const assignment=group.storage_assignment;
    if(!assignment||assignment.status!=="VALID"||!tiers.has(assignment.tier))continue;
    const station=assignment.position_in??((assignment.covered_start_in??assignment.start_in)+(assignment.covered_end_in??assignment.end_in))/2;
    const edge=assignment.load_ids.map(id=>edges.get(id)).find(e=>e&&storageInterval(e)[0]<=station&&station<=storageInterval(e)[1]);
    if(!edge)continue;
    const key=JSON.stringify([assignment.owner_kind,assignment.owner_uid,assignment.tier,assignment.start_in,assignment.end_in,assignment.position_in,assignment.kind]);
    const previous=markers.get(key);
    if(previous){previous.groups.push(group);continue;}
    const [lo,hi]=storageInterval(edge),forward=edge.source.x_in<edge.target.x_in||edge.source.x_in===edge.target.x_in&&edge.source.y_in<edge.target.y_in;
    const distance=(station-lo)/(hi-lo);
    markers.set(key,{edge,fraction:forward?distance:1-distance,groups:[group]});
  }
  return [...markers.values()];
}

export function CableStorageMarkers({data,view,review,groups,tiers,scale,viewport}:{data:ResolvedLayout;view:ConceptualLayout;review:CableReview;groups:ReviewGroup[];tiers:Set<Tier>;scale:number;viewport?:Viewport}) {
  const markers=useMemo(()=>storageMarkers(review,groups,tiers),[review,groups,tiers]);
  return <g className="cable-storage-markers" pointerEvents="none" aria-label="Cable storage locations">
    {markers.map(({edge,fraction,groups},index)=>{
      const a=projectReviewPoint(data,view,edge.source),b=projectReviewPoint(data,view,edge.target);
      if(!a||!b)return null;
      const x=a.x+(b.x-a.x)*fraction,y=a.y+(b.y-a.y)*fraction;
      if(!visibleLine({x,y},{x,y},viewport))return null;
      const storage=groups[0].storage_assignment!,label=storage.kind==="U_TURN"?"U-turn":"Slack storage";
      const description=`${label} · Tier ${storage.tier} · ${groups.length} groups · ${storage.position_in==null?"Position unspecified; badge placement is schematic":`Position ${formatInches(storage.position_in-storage.start_in)} from segment start`} · ${storage.extra_length_in==null?"Extra length unspecified":`Extra stored length ${formatInches(storage.extra_length_in)} per cable`}`;
      return <g key={`${edge.id}:${index}`} data-storage-badge="true" aria-label={description}>
        <circle cx={x} cy={y} r={10/scale} fill="#fff7e6" stroke="#8c5700" strokeWidth={1.3} vectorEffect="non-scaling-stroke"/>
        <text x={x} y={y} textAnchor="middle" dy=".35em" fontSize={15/scale} fill="#704400">↶</text>
        <text x={x+12/scale} y={y-9/scale} fontSize={10/scale} fill="#704400" paintOrder="stroke" stroke="white" strokeWidth={3/scale}>T{storage.tier} · {groups.length}</text>
        <title>{description}</title>
      </g>;
    })}
  </g>;
}
