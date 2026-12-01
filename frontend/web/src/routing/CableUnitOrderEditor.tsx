import { useEffect, useMemo, useRef, useState } from "react";
import { orderDraft, orderProblem, rackOrderedUnits, rackOrderDirection } from "./bundleOrdering";
import type { BundleContents, OrderDraft, OrderUnit, PairGridRules } from "./bundleOrderTypes";
import { CableTypeSectionDetail } from "./CableTypeSectionDetail";
import { PairGridCallout } from "./PairGridCallout";
import { RackPairSectionDetail, SectionGroupGrid } from "./RackPairSection";
import { clearCableTypeRules, rulesForCableType, sectionCableTypes, sectionTypeKey, setCableTypeRules } from "./sectionCableTypes";
import { sectionRackPairs } from "./sectionRackPairs";

type Props = { value: BundleContents; canManage: boolean; onDraft?: (draft:OrderDraft|null)=>void; onSave:(draft:OrderDraft)=>Promise<void>;
  onSelectGroup?:(uid:string|null)=>void; onSelectUnit?:(unit:OrderUnit|null)=>void; title?:string; basis?:"source"|"destination"; reversed?:boolean; sortCommand?:{basis:"source"|"destination";descending:boolean};onDirty?:(dirty:boolean)=>void;onReload?:()=>void;onReset?:()=>Promise<void>;mode?:"GRID"|"PHYSICAL";layoutUid?:string; groupByCableType?: boolean };

export function CableUnitOrderEditor({value,canManage,onDraft,onSave,onSelectGroup,onSelectUnit,title="Bundle-local order",basis="source",reversed=false,sortCommand,onDirty,onReload,onReset,mode="GRID",layoutUid,groupByCableType=false}:Props) {
  const [units,setUnits]=useState(value.units),[columns,setColumns]=useState(value.grid_columns),[rows,setRows]=useState(value.grid_rows);
  const [selected,setSelected]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [sortBasis,setSortBasis]=useState(basis),[swap,setSwap]=useState("");
  const [cableIds,setCableIds]=useState("");
  const [pairGrid,setPairGrid]=useState(value.pair_grid??null),[calloutOpen,setCalloutOpen]=useState(false);
  const [activePairKey, setActivePairKey] = useState<string | null>(null);
  const [activeTypeKey, setActiveTypeKey] = useState<string | null>(null);
  const calloutTrigger=useRef<HTMLButtonElement>(null);
  function restore() {setUnits(value.units);setColumns(value.grid_columns);setRows(value.grid_rows);setPairGrid(value.pair_grid??null);setError("");}
  useEffect(()=>{restore();setSelected(null);},[value.version]);
  useEffect(()=>{setSortBasis(basis);},[basis]);
  const problem=orderProblem(units,columns,rows),unit=units.find(u=>u.unit_uid===selected);
  const draft=orderDraft(value,units,columns,rows,pairGrid);
  const dirty=JSON.stringify(draft)!==JSON.stringify(orderDraft(value));
  useEffect(()=>{onDraft?.(dirty&&!problem?draft:null);},[units,columns,rows,pairGrid,value.version]);
  useEffect(()=>{onDirty?.(dirty);},[dirty]);
  useEffect(()=>{if(sortCommand){try {change(rackOrderedUnits(units,sortCommand.basis,sortCommand.descending,columns,rows));setSortBasis(sortCommand.basis);}catch(e){setError(String(e));}}},[sortCommand]);
  function choose(u:OrderUnit|null) {
    setSelected(u?.unit_uid??null);
    onSelectGroup?.(u?.kind==="RACK_PAIR"?u.review_group_uid??null:null);
    onSelectUnit?.(u?.kind==="CABLE_LIST"?u:null);
  }
  function selectPair(key: string | null) {
    setActivePairKey(key);
    if (selected) choose(null);
  }
  function selectType(key: string | null) {
    setActiveTypeKey(key);
    setCalloutOpen(false);
    selectPair(null);
  }
  function change(next:OrderUnit[], affected?: OrderUnit[]) {
    setUnits(next);
    setPairGrid(current => affected ? clearCableTypeRules(current, affected) : null);
    setError("");
  }
  function closeCallout() {setCalloutOpen(false);calloutTrigger.current?.focus();}
  function applyPairGrid(next:OrderUnit[], width:number, height:number, rules:PairGridRules) {
    const cableType = activeType?.cableType;
    setUnits(next);setColumns(width);setRows(height);
    setPairGrid(current => cableType ? setCableTypeRules(current, cableType, rules, activeType?.box) : { ...rules, version: 1, cable_types: null });
    setError("");closeCallout();
  }
  const direction=rackOrderDirection(units,sortBasis),descending=direction==="DESC";
  function flip() {try {change(rackOrderedUnits(units,sortBasis,!descending,columns,rows));}catch(e){setError(String(e));}}
  function patch(values:Partial<OrderUnit>) {if(unit)change(units.map(u=>u.unit_uid===unit.unit_uid?{...u,...values}:u), [unit]);}
  const reference=value.reference.column_1_direction;
  const opposite={NORTH:"SOUTH",SOUTH:"NORTH",WEST:"EAST",EAST:"WEST"}[reference];
  const first=`${value.reference.column_1_is_inner?"Inner · ":""}${reference}`,last=`${value.reference.column_1_is_inner?"Outer · ":""}${opposite}`;
  const safeDimension = (n: number) => Math.min(64, Math.max(1, Math.trunc(n) || 1));
  const drawing = { columns: safeDimension(columns), rows: safeDimension(rows), mode, reversed, sides: [first, last] as [string, string] };
  const typeGroups = useMemo(() => groupByCableType ? sectionCableTypes(units, drawing.columns, drawing.rows) : [],
    [groupByCableType, units, drawing.columns, drawing.rows]);
  const activeType = typeGroups.find(group => group.key === activeTypeKey);
  const pairUnits = groupByCableType ? activeType?.units : units;
  const groups = useMemo(() => sectionRackPairs(pairUnits ?? [], drawing.columns, drawing.rows), [pairUnits, drawing.columns, drawing.rows]);
  const activePair = groups.find(group => group.key === activePairKey);
  const rules = rulesForCableType(pairGrid, activeType?.cableType ?? null, activeType?.box);
  const scope = activeType ? { label: activeType.label, previous: activeType.bounds,
    fixed: typeGroups.filter(group => group !== activeType).flatMap(group => group.units) } : undefined;
  function pickUnit(next: OrderUnit) { setSwap(""); choose(next); }
  function movePairToOtherBox() {
    if (!activeType?.cableType || !activePair) return;
    const box = activeType.box === 1 ? 2 : 1;
    const target = sectionTypeKey(activeType.cableType, box);
    const members = new Set(activePair.units.map(member => member.unit_uid));
    const moved = activePair.units.map(member => ({ ...member, section_box: box === 2 ? 2 as const : null }));
    change(units.map(member => members.has(member.unit_uid) ? { ...member, section_box: box === 2 ? 2 : null } : member), [...activePair.units, ...moved]);
    setActiveTypeKey(target);
    choose(null);
  }
  function addCableList() {
    const ids = cableIds.split(/[\s,]+/).filter(Boolean), id = `draft:${ids.join(":")}`;
    const next: OrderUnit = { kind: "CABLE_LIST", cable_uids: ids, unit_uid: id, resolved_label: `${ids.length} selected cable(s)`,
      cable_count: ids.length, layer: 1, position: 1, slot_width: 1, slot_height: 1 };
    change([...units, next], [next]);
    setCableIds("");
    if (groupByCableType) setActiveTypeKey("mixed");
    setActivePairKey(`unit:${id}`);
    choose(next);
  }
  const editUnit = canManage && unit && activePair?.units.includes(unit) && <fieldset disabled={busy}>
    <legend>Selected bundle position</legend>
    <small>Edit the coordinates below or select an empty cell in the sectional overview.</small>
    <div className="order-unit-fields">
      {([["layer", "Layer"], ["position", "Position"], ["slot_width", "Cell width"], ["slot_height", "Cell height"]] as const)
        .map(([key, label]) => <label key={key}>{label}<input type="number" min={1} max={64} value={unit[key]} onChange={e => patch({ [key]: Number(e.target.value) })} /></label>)}
      <label className="order-unit-wide">Swap position with<select value={swap} onChange={e => setSwap(e.target.value)}><option value="">Choose unit</option>
        {units.filter(u => u.unit_uid !== selected).map(u => <option key={u.unit_uid} value={u.unit_uid}>{u.resolved_label}</option>)}
      </select></label>
      <button type="button" disabled={!swap || busy} onClick={() => {
        const other = units.find(u => u.unit_uid === swap);
        if (other) change(units.map(u => u.unit_uid === unit.unit_uid ? { ...u, layer: other.layer, position: other.position } :
          u.unit_uid === other.unit_uid ? { ...u, layer: unit.layer, position: unit.position } : u), [unit, other]);
      }}>Swap</button>
      <button type="button" disabled={busy} onClick={() => { change(units.filter(u => u.unit_uid !== selected), [unit]); choose(null); }}>Remove unit</button>
    </div>
  </fieldset>;
  return <section className="cable-unit-order-editor" aria-label={title}>
    <h4>{title}</h4>
    <small>{value.status}{value.inherited?` · inherits ${value.defined_end}`:""} · {units.length} units · {units.reduce((n,u)=>n+(u.cable_count??0),0).toLocaleString()} cables</small>
    {!groupByCableType && <div className="pair-grid-inspector-actions"><button type="button" ref={calloutTrigger} aria-haspopup="dialog" onClick={()=>{selectPair(null);setCalloutOpen(true);}}>Open rack-pair grids</button>
      {pairGrid&&<small>{groups.filter(group => group.rackPair).length} rack pairs · {Math.max(0,...units.map(u=>u.layer+u.slot_height-1))} occupied bundle layers · {pairGrid.pairs_across} pairs across · {dirty?"draft recipe":"saved recipe"}</small>}
    </div>}
    {calloutOpen && (!groupByCableType || activeType) && <PairGridCallout units={activeType?.units ?? units} reference={value.reference}
      recipe={activeType ? rules : pairGrid} columns={columns} rows={rows} canManage={canManage&&!busy} reversed={reversed}
      layoutUid={layoutUid} onClose={closeCallout} onSelectUnit={choose} onApply={applyPairGrid} scope={scope}/>}
    {canManage&&<div className="order-default-controls"><label>Rack position at<select aria-label="Rack ordering endpoint" value={sortBasis} onChange={e=>setSortBasis(e.target.value as typeof sortBasis)}><option value="source">Source rack</option><option value="destination">Destination rack</option></select></label><button type="button" disabled={busy||!units.some(u=>u[sortBasis==="source"?"source_rack_position":"destination_rack_position"]!=null)} aria-label={`Flip ${sortBasis} rack position order`} aria-pressed={descending} onClick={flip}>{direction==="CUSTOM"?"Custom ↕":descending?"Descending ↓":"Ascending ↑"} · flip</button></div>}
    <SectionGroupGrid drawing={drawing} groups={groupByCableType ? typeGroups : groups} activeKey={groupByCableType ? activeTypeKey : activePairKey}
      onSelect={groupByCableType ? selectType : selectPair} level={groupByCableType ? "cable-type" : "rack-pair"}
      onPickCell={canManage && !busy && unit && activePair ? (position, layer) => patch({ position, layer }) : undefined} />
    {activeType ? <CableTypeSectionDetail key={activeType.key} group={activeType} drawing={drawing} pairs={groups} activePair={activePair}
      rules={rules} customized={pairGrid?.cable_types?.some(entry => entry.cable_type === activeType.cableType && (entry.box ?? 1) === activeType.box) ?? false}
      selected={selected} onSelectPair={selectPair} onSelectUnit={pickUnit} onClose={() => selectType(null)}
      arrangeButton={canManage && activeType.cableType && <button type="button" ref={calloutTrigger} aria-haspopup="dialog" disabled={busy}
        onClick={() => setCalloutOpen(true)}>Edit arrangement rules</button>}>
      {canManage && activePair?.rackPair && activeType.cableType &&
        (activeType.box === 2 || groups.length > 1 || typeGroups.some(group => group.cableType === activeType.cableType && group.box === 2)) &&
        <button type="button" disabled={busy} onClick={movePairToOtherBox}>{activeType.box === 2 ? "Move rack pair to Box 1" : "Move rack pair to Box 2"}</button>}
      {editUnit}
    </CableTypeSectionDetail>
      : !groupByCableType && activePair && <RackPairSectionDetail key={activePair.key} group={activePair} drawing={drawing}
        selected={selected} onSelectUnit={pickUnit} onClose={() => selectPair(null)}>{editUnit}</RackPairSectionDetail>}
    {!units.length&&<p className="routing-notice">Empty section · no ordered cable units.</p>}
    {canManage&&<>
      <details><summary>Grid / explicit cable list</summary><div className="order-unit-fields"><label>Columns<input type="number" min={1} max={64} value={columns} onChange={e=>{setColumns(Number(e.target.value));setPairGrid(null);}}/></label><label>Layers<input type="number" min={1} max={64} value={rows} onChange={e=>{setRows(Number(e.target.value));setPairGrid(null);}}/></label></div><label className="routing-select-label">Actual cable IDs (one per line)<textarea value={cableIds} onChange={e=>setCableIds(e.target.value)}/></label><button disabled={!cableIds.trim()} onClick={addCableList}>Add one cable-list unit</button></details>
      {problem&&<p className="routing-error" role="alert">{problem}</p>}{error&&<p className="routing-error" role="alert">{error}{onReload&&<button onClick={onReload}>Reload saved order</button>}</p>}
      <div className="section-view-controls"><button disabled={!dirty||!!problem||busy} onClick={async()=>{setBusy(true);setError("");try {await onSave(draft);}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}}>{busy?"Saving order…":"Save this end’s order"}</button><button disabled={!dirty||busy} onClick={restore}>Discard changes</button></div>
      {pairGrid&&!groupByCableType&&<small>Manual cell edits or a flat sort clear the nested recipe from the draft.</small>}
      {onReset&&<button disabled={dirty||busy} onClick={async()=>{setBusy(true);try {await onReset();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}}>Use inherited / generated order</button>}
      <small>{dirty?"Unsaved draft · valid changes update the crossing preview.":"Changing order does not change manual cable routes."}</small>
    </>}
    {value.errors?.map(e=><p role="alert" className="routing-error" key={e}>{e}</p>)}
  </section>;
}
