import { formatInches } from "./dimensions";
import { groupLabel } from "./manualRouteEngine";
import type { ManualRouteEditor } from "./useManualRouteEditor";
import type { Tier } from "./types";
import type { RouteStopKind } from "./sharedRoutePlanner";
import { useContext } from "react";
import { FdpRackLabels } from "../FdpRackLabels";

export function SharedRouteControls({editor:e}:{editor:ManualRouteEditor}) {
  const labels=useContext(FdpRackLabels);
  const {required,results,errors,pending,checked}=e.shared;
  return <div className="shared-route-controls">
    <p className="manual-edit-help">Click pathways to add ordered stops, including segments outside the current route. Each click adds a visit; use Remove or Undo to delete it. A* connects each group's own endpoints locally. U-turn includes travel into the selected segment and back out in the opposite direction; slack storage continues through it.</p>
    <label>Next map click<select aria-label="Next route stop kind" value={e.clickKind??'VIA'} disabled={e.busy} onChange={event=>e.setClickKind(event.target.value as RouteStopKind)}>
      <option value="VIA">Pass through segment</option><option value="SLACK_STORAGE">Slack storage · keep direction</option><option value="U_TURN">U-turn · reverse direction</option>
    </select></label>
    <ol className="shared-route-segments" aria-label="Required shared segments">{required.map((item,index)=><li key={item.id}>
      <b>{index+1}. {item.label}</b>
      <label>Stop kind<select aria-label={`Route stop kind ${index+1}`} value={item.kind??'VIA'} disabled={e.busy} onChange={event=>e.shared.update(item.id,{kind:event.target.value as RouteStopKind})}>
        <option value="VIA">Pass through</option><option value="SLACK_STORAGE">Slack storage · keep direction</option><option value="U_TURN">U-turn · reverse direction</option>
      </select></label>
      {!item.opening && <label>Required tier<select aria-label={`Required tier for segment ${index+1}`} value={item.tier ?? ""} disabled={e.busy}
        onChange={event=>e.shared.setTier(item.id,event.target.value ? Number(event.target.value) as Tier : null)}>
        <option value="">Any selected tier</option>{[1,2,3].map(tier=><option key={tier} value={tier}>Tier {tier}</option>)}
      </select></label>}
      {item.kind&&item.kind!=='VIA'&&<>
        <label>Position in hosting segment — optional<input aria-label={`Storage position for stop ${index+1}`} value={item.position??''} placeholder={'e.g. 3\'-0" or 36 in'} disabled={e.busy} onChange={event=>e.shared.update(item.id,{position:event.target.value})}/></label>
        <label>Extra stored length per cable — optional<input aria-label={`Extra stored length for stop ${index+1}`} value={item.extraLength??''} placeholder={'e.g. 8\'-0" or 96 in'} disabled={e.busy} onChange={event=>e.shared.update(item.id,{extraLength:event.target.value})}/></label>
        <label>Storage notes<input aria-label={`Storage notes for stop ${index+1}`} value={item.notes??''} maxLength={2000} disabled={e.busy} onChange={event=>e.shared.update(item.id,{notes:event.target.value})}/></label>
        <small>{item.kind==='U_TURN'?'Turnaround is schematic at the selected segment end; the return traversal is included.':'Slack storage adds no direction reversal.'} Optional position is measured from its low-coordinate end; extra stored length stays separate from Planar pathway length.</small>
      </>}
      <div className="manual-actions">
        <button aria-label={`Move required segment ${index+1} earlier`} disabled={e.busy || index === 0} onClick={()=>e.shared.move(index,-1)}>↑</button>
        <button aria-label={`Move required segment ${index+1} later`} disabled={e.busy || index === required.length-1} onClick={()=>e.shared.move(index,1)}>↓</button>
        <button aria-label={`Remove required segment ${index+1}`} disabled={e.busy} onClick={()=>e.shared.remove(item.id)}>Remove</button>
      </div>
    </li>)}</ol>
    {!required.length && <p className="routing-notice">{e.draft?.routeBasis==='SHORTEST'
      ?'New A* shortest-path proposals use the selected endpoint tiers. Add new stops or save these proposals.'
      :e.groups.some(group=>group.route_source==='MANUAL')
        ?'The saved complete routes are loaded, but the original shared-click list was not stored. To discard those paths, choose Start over with A* shortest path above, then add new stops or save the shortest proposals.'
        :'Tier-only edits are planned without requiring a map click. Current physical routes are retained where the chosen tiers support them; otherwise review the shortest proposal before saving. Add stops to specify a different route.'}</p>}
    <div className="manual-actions"><button disabled={!required.length || e.busy} onClick={e.undo}>Undo segment choice</button><button disabled={!required.length || e.busy} onClick={e.clearDraft}>Clear required segments</button></div>
    <p role="status" aria-live="polite">{pending ? `Planning locally · ${checked} / ${e.groups.length} groups checked…` : `${e.completed} / ${e.groups.length} routes ready${required.length?' through all required segments':''}`}</p>
    {Object.keys(errors).length > 0 && <div className="routing-error" role="alert"><b>Some groups need attention. The batch cannot be saved.</b><ul>{e.groups.filter(g=>errors[g.uid]).map(g=><li key={g.uid}><button onClick={()=>e.setActiveUid(g.uid)}>{groupLabel(g,labels)}</button><span>{errors[g.uid]}</span></li>)}</ul></div>}
    {!pending && <details className="shared-route-results"><summary>Review {e.completed} proposed group routes</summary><ul>{e.groups.filter(g=>results[g.uid]).map(g=>{
      const result=results[g.uid];return <li key={g.uid}><button aria-pressed={e.activeUid === g.uid} onClick={()=>e.setActiveUid(g.uid)}>{groupLabel(g,labels)}</button>
        <small>Planar pathway length: {formatInches(result.path.planar_length_in)} · {result.path.vertical_transition_count} tier changes{result.reversed ? " · reverse traversal" : ""}</small></li>;
    })}</ul></details>}
  </div>;
}
