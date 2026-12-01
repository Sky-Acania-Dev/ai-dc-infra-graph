import {formatInches} from './dimensions';
import type {ReviewPath} from './types';

export function RouteManeuverSummary({route}:{route:ReviewPath|null}) {
  if(!route?.maneuvers?.length)return null;
  return <details className="route-maneuver-summary"><summary>{route.maneuvers.length} route storage stops</summary><ol>
    {route.maneuvers.map((stop,index)=><li key={stop.uid??index}>{stop.kind==='U_TURN'?'U-turn · reverse flow':'Slack storage · continue flow'} · {stop.label??'Saved segment'} · Tier {route.points[stop.after_edge_index+1]?.tier}
      <small>{stop.position_in==null?'Position unspecified':`Position ${formatInches(stop.position_in)} from hosting interval start`} · {stop.extra_length_in==null?'Extra length unspecified':`Extra stored length ${formatInches(stop.extra_length_in)} per cable`}</small>
      {stop.kind==='U_TURN'&&<small>Turnaround at segment end is schematic; return traversal is included in Planar pathway length.</small>}
      {stop.notes&&<small>{stop.notes}</small>}
    </li>)}
  </ol></details>;
}
