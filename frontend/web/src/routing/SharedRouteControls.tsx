import { formatInches } from "./dimensions";
import { groupLabel } from "./manualRouteEngine";
import type { ManualRouteEditor } from "./useManualRouteEditor";
import type { Tier } from "./types";
import { useContext } from "react";
import { FdpRackLabels } from "../FdpRackLabels";

export function SharedRouteControls({editor:e}:{editor:ManualRouteEditor}) {
  const labels=useContext(FdpRackLabels);
  const {required,results,errors,pending,checked}=e.shared;
  return <div className="shared-route-controls">
    <p className="manual-edit-help">Click the segments every selected group must pass, in order along the shared route. Click again to remove one. Each group gets its own A* approach and exit; travel can run in either direction. All planning stays local until Save.</p>
    <ol className="shared-route-segments" aria-label="Required shared segments">{required.map((item,index)=><li key={item.id}>
      <b>{index+1}. {item.label}</b>
      {!item.opening && <label>Required tier<select aria-label={`Required tier for segment ${index+1}`} value={item.tier ?? ""} disabled={e.busy}
        onChange={event=>e.shared.setTier(item.id,event.target.value ? Number(event.target.value) as Tier : null)}>
        <option value="">Any selected tier</option>{[1,2,3].map(tier=><option key={tier} value={tier}>Tier {tier}</option>)}
      </select></label>}
      <div className="manual-actions">
        <button aria-label={`Move required segment ${index+1} earlier`} disabled={e.busy || index === 0} onClick={()=>e.shared.move(index,-1)}>↑</button>
        <button aria-label={`Move required segment ${index+1} later`} disabled={e.busy || index === required.length-1} onClick={()=>e.shared.move(index,1)}>↓</button>
        <button aria-label={`Remove required segment ${index+1}`} disabled={e.busy} onClick={()=>e.shared.remove(item.id)}>Remove</button>
      </div>
    </li>)}</ol>
    {!required.length && <p className="routing-notice">Select the first required segment on the map. Existing saved routes stay unchanged while you build this batch.</p>}
    <div className="manual-actions"><button disabled={!required.length || e.busy} onClick={e.undo}>Undo segment choice</button><button disabled={!required.length || e.busy} onClick={e.clearDraft}>Clear required segments</button></div>
    {required.length > 0 && <p role="status" aria-live="polite">{pending ? `Planning locally · ${checked} / ${e.groups.length} groups checked…` : `${e.completed} / ${e.groups.length} routes ready through all required segments`}</p>}
    {Object.keys(errors).length > 0 && <div className="routing-error" role="alert"><b>Some groups need attention. The batch cannot be saved.</b><ul>{e.groups.filter(g=>errors[g.uid]).map(g=><li key={g.uid}><button onClick={()=>e.setActiveUid(g.uid)}>{groupLabel(g,labels)}</button><span>{errors[g.uid]}</span></li>)}</ul></div>}
    {required.length > 0 && !pending && <details className="shared-route-results"><summary>Review {e.completed} proposed group routes</summary><ul>{e.groups.filter(g=>results[g.uid]).map(g=>{
      const result=results[g.uid];return <li key={g.uid}><button aria-pressed={e.activeUid === g.uid} onClick={()=>e.setActiveUid(g.uid)}>{groupLabel(g,labels)}</button>
        <small>Planar pathway length: {formatInches(result.path.planar_length_in)} · {result.path.vertical_transition_count} tier changes{result.reversed ? " · reverse traversal" : ""}</small></li>;
    })}</ul></details>}
  </div>;
}
