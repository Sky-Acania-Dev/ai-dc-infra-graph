import {formatInches} from "./dimensions";
import type {CableStorageEditor} from "./useCableStorageEditor";
import type {StorageAssignment} from "./types";

export function StorageAssignmentSummary({value}:{value:StorageAssignment}) {
  return <small className={value.status==="NEEDS_REVIEW"?"routing-error":"storage-assignment-summary"}>
    ↶ {value.kind==="U_TURN"?"U-turn annotation":"Slack storage"} · {value.label} · Tier {value.tier}
    <br/>{value.position_in==null?"Position unspecified":`Position ${formatInches(value.position_in-value.start_in)} from segment start`}
    {" · "}{value.extra_length_in==null?"Extra length unspecified":`Extra stored length ${formatInches(value.extra_length_in)} per cable`}
    {value.reason&&<><br/>{value.reason}</>}
    {value.notes&&<><br/>{value.notes}</>}
  </small>;
}

export function CableStoragePanel({editor:e}:{editor:CableStorageEditor&{planRoute?:()=>void}}) {
  if(!e.open)return null;
  return <section className="cable-storage-panel" aria-label="U-turn and slack storage editor">
    <h4>U-turn / slack storage</h4>
    <p>{e.selected.length} selected rack-pair/type groups · {e.selected.reduce((n,g)=>n+g.count,0).toLocaleString()} cables</p>
    {e.planRoute&&<button disabled={e.busy} onClick={e.planRoute}>Plan route with multiple / off-route storage stops</button>}
    <p className="routing-notice">Use the route planner above for actual direction-changing U-turns and multiple stops. The form below keeps the existing single-location annotation workflow and does not change route direction.</p>
    <p className="routing-notice">Choose a hosting segment below or click it on the map. Only segments already used by every selected group on the same tier are offered. Existing route chains stay unchanged.</p>
    <fieldset disabled={e.busy}>
      <label>Local maneuver<select aria-label="Storage maneuver" value={e.kind} onChange={event=>e.setKind(event.target.value as StorageAssignment["kind"])}><option value="SLACK_STORAGE">Slack storage</option><option value="U_TURN">U-turn</option></select></label>
      <label>Hosting segment and tier<select aria-label="Storage hosting segment" value={e.key} onChange={event=>e.setKey(event.target.value)}><option value="" disabled>Choose a segment</option>{e.choices.map(c=><option key={c.key} value={c.key}>{c.label} · Tier {c.tier} · {formatInches(c.minimumOffset)}–{formatInches(c.maximumOffset)}</option>)}</select></label>
      {!e.choices.length&&<p className="routing-notice">No shared segment is available. Edit the routes first, or select a smaller set of groups.</p>}
      {e.choice&&<p className="routing-notice">Position is measured from the segment’s low-coordinate end (the geometric NORTH or WEST end). The common routed interval is {formatInches(e.choice.minimumOffset)}–{formatInches(e.choice.maximumOffset)}.</p>}
      <label>Position along segment — optional<input aria-label="Storage position" value={e.position} onChange={event=>e.setPosition(event.target.value)} placeholder={'e.g. 8\'-0" or 96 in'}/></label>
      <label>Extra stored length per cable — optional<input aria-label="Extra stored length" value={e.extraLength} onChange={event=>e.setExtraLength(event.target.value)} placeholder={'e.g. 16\'-0" or 192 in'}/></label>
      <label>Storage notes<textarea aria-label="Storage notes" value={e.notes} maxLength={2000} onChange={event=>e.setNotes(event.target.value)}/></label>
    </fieldset>
    <p className="routing-notice">Blank values remain unspecified. Extra stored length is separate from Planar pathway length. The map badge is schematic; no turn radius or exact cable length is calculated.</p>
    {e.selected.some(g=>g.storage_assignment)&&<p className="routing-notice">V1 stores one assignment per cable group. Saving replaces the selected groups’ existing storage assignments only.</p>}
    {e.localError&&<p role="status">{e.localError}</p>}
    {e.changed&&<p role="alert" className="routing-error">Cable review changed. Cancel and reopen this editor before saving.</p>}
    {e.error&&<p role="alert" className="routing-error">{e.error}</p>}
    {e.busy&&<p role="status">Saving storage assignments…</p>}
    <div className="manual-actions"><button disabled={!e.canSave} onClick={()=>void e.save()}>Save storage assignment</button><button disabled={!e.canRemove} onClick={()=>void e.save(true)}>Remove selected storage assignments</button><button disabled={e.busy} onClick={e.cancel}>Cancel storage editing</button></div>
  </section>;
}
