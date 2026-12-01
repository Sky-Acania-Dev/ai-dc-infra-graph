import {projectReviewPoint,visibleLine,type Viewport} from './cableReviewProjection';
import type {ConceptualLayout} from './conceptualLayout';
import type {ResolvedLayout,ReviewGroup,Tier} from './types';

/** Display curves indicate explicit route reversal; they are not measured bend radii. */
export function RouteManeuverMarkers({data,view,groups,tiers,scale,viewport}:{data:ResolvedLayout;view:ConceptualLayout;groups:ReviewGroup[];tiers:Set<Tier>;scale:number;viewport?:Viewport}) {
  const markers=new Map<string,{a:{x:number;y:number};b:{x:number;y:number};kind:string;tier:Tier;label:string;groups:Set<string>;order:number}>();
  for(const group of groups)for(const [index,stop] of (group.route?.maneuvers??[]).entries()) {
    const from=group.route!.points[stop.after_edge_index],point=group.route!.points[stop.after_edge_index+1];
    if(!from||!point||!tiers.has(point.tier))continue;
    const a=projectReviewPoint(data,view,from),b=projectReviewPoint(data,view,point);
    if(!a||!b||!visibleLine(a,b,viewport))continue;
    const key=JSON.stringify([stop.uid,point.x_in,point.y_in,point.tier,stop.kind]);
    const existing=markers.get(key);
    if(existing){existing.groups.add(group.uid);continue;}
    markers.set(key,{a,b,kind:stop.kind,tier:point.tier,label:stop.label??'Route stop',groups:new Set([group.uid]),order:index+1});
  }
  return <g pointerEvents="none" className="route-maneuver-markers" aria-label="Ordered route maneuvers">{[...markers].map(([key,m])=>{
    const dx=m.b.x-m.a.x,dy=m.b.y-m.a.y,length=Math.hypot(dx,dy)||1,x=dx/length,y=dy/length,s=1/scale;
    const p=(along:number,across:number)=>`${m.b.x+x*along*s-y*across*s},${m.b.y+y*along*s+x*across*s}`;
    return <g key={key} data-route-maneuver={m.kind} aria-label={`${m.kind==='U_TURN'?'U-turn · opposite return flow':'Slack storage · continue flow'} · stop ${m.order} · ${m.label} · Tier ${m.tier} · ${m.groups.size} groups`}>
      {m.kind==='U_TURN'?<path d={`M${p(-14,5)} L${p(0,5)} Q${p(9,0)} ${p(0,-5)} L${p(-14,-5)} M${p(-10,-8)} L${p(-14,-5)} L${p(-10,-2)}`} fill="none" stroke="#a65300" strokeWidth={2} vectorEffect="non-scaling-stroke"/>:<text x={m.b.x} y={m.b.y} fontSize={16*s} fill="#a65300">≈</text>}
      <text x={m.b.x+12*s} y={m.b.y-12*s} fontSize={10*s} fill="#a65300" paintOrder="stroke" stroke="white" strokeWidth={3*s}>{m.order} · T{m.tier}</text>
      <title>{m.kind==='U_TURN'?'Explicit U-turn; schematic reversal at segment end.':'Storage stop; travel direction is unchanged.'}</title>
    </g>;
  })}</g>;
}
