import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { routingApi } from "./api";
import { orderProblem, unitSelector } from "./bundleOrdering";
import type { BundleContents, OrderUnit, PairGridRules, PairGridShape, RackPair } from "./bundleOrderTypes";
import { defaultPairGrid, layoutPairGrid, pairKey, type RackPairBlock } from "./pairGridLayout";
import { CABLE_STYLES } from "./RouteStroke";
import { SectionCalloutHost } from "./sectionCalloutHost";
import { placeCableTypeGrid, rulesForCableType } from "./sectionCableTypes";
import { sectionColumn, type Footprint } from "./sectionRackPairs";

const presets: Array<[number, number | null]> = [[2, null], [2, 2], [2, 4], [4, 2]];

function ShapeControls({ shape, onChange }: { shape: PairGridShape; onChange: (shape: PairGridShape) => void }) {
  return <>
    <div className="pair-grid-presets" role="group" aria-label="Bundle grid presets">
      {presets.map(([columns, layers]) => <button key={`${columns}:${layers}`} type="button" aria-pressed={shape.columns === columns && shape.layers === layers}
        onClick={() => onChange({ columns, layers })}>{columns} × {layers ?? "auto"}</button>)}
    </div>
    <div className="pair-grid-fields">
      <NumberField label="Bundle columns" value={shape.columns} onChange={columns => onChange({ ...shape, columns: columns ?? 0 })} />
      <NumberField label="Bundle layers" value={shape.layers} optional onChange={layers => onChange({ ...shape, layers })} />
    </div>
  </>;
}

function NumberField({ label, value, optional, onChange }: { label: string; value: number | null; optional?: boolean; onChange: (value: number | null) => void }) {
  return <label>{label}<input type="number" min={1} max={64} step={1} value={value ?? ""} placeholder={optional ? "Auto" : undefined}
    onChange={event => onChange(event.target.value === "" && optional ? null : Number(event.target.value))} /></label>;
}

function SectionGrid({ blocks, width, height, columns, rows, selected, onSelect, reversed, reference }: {
  blocks: RackPairBlock[]; width: number; height: number; columns: number; rows: number; selected?: string; onSelect: (block: RackPairBlock) => void;
  reversed: boolean; reference: BundleContents["reference"];
}) {
  const cell = 33, pad = 10, top = 29;
  width = Math.max(width, columns); height = Math.max(height, rows);
  const w = width * cell, h = height * cell;
  const x = (position: number, columns: number) => pad + (reversed ? width - position - columns + 1 : position - 1) * cell;
  const y = (layer: number, layers: number) => top + (height - layer - layers + 1) * cell;
  const side = reference.column_1_is_inner ? "Inner" : reference.column_1_direction;
  const farSide = reference.column_1_is_inner ? "Outer" : { NORTH: "SOUTH", SOUTH: "NORTH", EAST: "WEST", WEST: "EAST" }[reference.column_1_direction];
  return <div className="pair-grid-svg-scroll">
    <svg role="group" aria-label="Groove preview by rack pair" width={Math.min(2000, w + 2 * pad)} viewBox={`0 0 ${w + 2 * pad} ${top + h + 12}`}>
      <text x={pad} y={18}>{reversed ? farSide : side}</text><text x={pad + w} y={18} textAnchor="end">{reversed ? side : farSide}</text>
      <rect className="pair-grid-outline" x={x(1, columns)} y={y(1, rows)} width={columns * cell} height={rows * cell} />
      {blocks.map((block, index) => <g key={block.key} role="button" tabIndex={0} aria-label={`Inspect rack pair ${block.label}`} aria-pressed={block.key === selected}
        onClick={() => onSelect(block)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(block); } }}>
        <title>{block.label} · {block.units.length} bundles{block.overflow ? " · outside grid" : ""}</title>
        <rect className={block.overflow ? "pair-grid-block-overflow" : "pair-grid-block"} x={x(block.position, block.width) + 1} y={y(block.layer, block.height) + 1}
          width={block.width * cell - 2} height={block.height * cell - 2} />
        {block.units.map(unit => <rect key={unit.unit_uid} x={x(unit.position, unit.slot_width) + 4} y={y(unit.layer, unit.slot_height) + 4}
          width={unit.slot_width * cell - 8} height={unit.slot_height * cell - 8} fill={unit.cable_class ? CABLE_STYLES[unit.cable_class].color : "#64748b"} opacity=".24" />)}
        <text x={x(block.position, block.width) + block.width * cell / 2} y={y(block.layer, block.height) + 18} textAnchor="middle">{block.width > 1 ? block.label : index + 1}</text>
      </g>)}
    </svg>
  </div>;
}

export function PairGridCallout({ units, reference, recipe: savedRecipe, columns: initialColumns, rows: initialRows, canManage,
  reversed, layoutUid, onSelectUnit, onClose, onApply, scope }: {
  units: OrderUnit[]; reference: BundleContents["reference"]; recipe: PairGridRules | null; columns: number; rows: number;
  canManage: boolean; reversed: boolean; layoutUid?: string; onSelectUnit: (unit: OrderUnit) => void; onClose: () => void;
  onApply: (units: OrderUnit[], columns: number, rows: number, recipe: PairGridRules) => void;
  scope?: { label: string; fixed: OrderUnit[]; previous: Footprint | null };
}) {
  const host = useContext(SectionCalloutHost), heading = useId(), close = useRef<HTMLButtonElement>(null);
  const [recipe, setRecipe] = useState(savedRecipe ?? (scope ? rulesForCableType(null, null) : defaultPairGrid));
  const [columns, setColumns] = useState(initialColumns), [rows, setRows] = useState(initialRows);
  const [selected, setSelected] = useState<string>(""), [activeUnit, setActiveUnit] = useState<string>("");
  const [resolvedPairs, setResolvedPairs] = useState<Record<string, RackPair | null>>({});
  const [lookupError, setLookupError] = useState("");
  const pendingLists = useMemo(() => units.filter(u => u.kind === "CABLE_LIST" && u.rack_pair === undefined && u.membership_status !== "STALE"), [units]);
  useEffect(() => { close.current?.focus(); }, []);
  useEffect(() => {
    if (!layoutUid || !pendingLists.length) return;
    const controller = new AbortController();
    void (async () => {
      for (const unit of pendingLists) {
        try {
          const data = await routingApi.unitCables(layoutUid, unitSelector(unit), controller.signal);
          if (controller.signal.aborted) return;
          setResolvedPairs(value => ({ ...value, [unit.unit_uid]: data.rack_pair ?? null }));
        } catch (error) {
          if (controller.signal.aborted) return;
          setLookupError(error instanceof Error ? error.message : String(error));
          setResolvedPairs(value => ({ ...value, [unit.unit_uid]: null }));
        }
      }
    })();
    return () => controller.abort();
  }, [layoutUid, pendingLists]);
  const loading = !!layoutUid && pendingLists.some(u => !(u.unit_uid in resolvedPairs));
  const source = useMemo(() => units.map(u => u.rack_pair === undefined && u.unit_uid in resolvedPairs ? { ...u, rack_pair: resolvedPairs[u.unit_uid] } : u), [units, resolvedPairs]);
  const layout = useMemo(() => layoutPairGrid(source, recipe, columns, rows), [source, recipe, columns, rows]);
  const placement = scope && !layout.error && !layout.unplaced.length ?
    placeCableTypeGrid(layout.width, layout.height, columns, rows, scope.fixed, scope.previous) : null;
  const shifted = placement ? layout.units.map(unit => ({
    ...unit, position: unit.position + placement.position - 1, layer: unit.layer + placement.layer - 1,
  })) : layout.units;
  const combined = scope ? [...scope.fixed, ...shifted] : shifted;
  const block = layout.blocks.find(b => b.key === selected);
  const override = recipe.overrides.find(o => pairKey(o.cabinet_uids) === selected);
  const problem = layout.error ?? (!layout.unplaced.length && units.length
    ? scope && !placement ? "No contiguous box fits alongside the other cable types. Adjust the rules or enlarge the section grid." :
      orderProblem(combined, columns, rows)
    : null);
  function update(values: Partial<PairGridRules>) { setRecipe(current => ({ ...current, ...values })); }
  function selectBlock(next: RackPairBlock | undefined) { setSelected(next?.key ?? ""); setActiveUnit(""); }
  function updateOverride(shape: PairGridShape | null) {
    if (!block) return;
    setRecipe(current => ({ ...current, overrides: [...current.overrides.filter(o => pairKey(o.cabinet_uids) !== block.key),
      ...(shape ? [{ ...shape, cabinet_uids: block.cabinetUids }] : [])] }));
  }
  const callout = <section className={`routing-page pair-grid-callout ${host ? "pair-grid-callout-hosted" : ""}`} role="dialog" aria-labelledby={heading}
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
    <header><div><h3 id={heading}>{scope ? `${scope.label} arrangement rules` : "Rack-pair grids"}</h3><small>One grid inside each rack pair, then one grid for the pairs. Dimensions are logical cells.</small></div>
      <button ref={close} type="button" onClick={onClose} aria-label="Close rack-pair grid">Close</button></header>
    <div className="pair-grid-callout-body">
      {canManage && <div className="pair-grid-rules">
        <fieldset><legend>1. Bundles within each pair</legend>
          <ShapeControls shape={recipe.inner} onChange={inner => update({ inner })} />
          <label>Order bundles by<select value={recipe.bundle_order} onChange={e => update({ bundle_order: e.target.value as PairGridRules["bundle_order"] })}>
            <option value="TYPE">Cable type, then label</option><option value="LABEL">Bundle label</option></select></label>
          <label className="pair-grid-check"><input type="checkbox" checked={recipe.reverse_bundles} onChange={e => update({ reverse_bundles: e.target.checked })} />Reverse bundle order</label>
        </fieldset>
        <fieldset><legend>{scope ? "2. Rack pairs within this cable type" : "2. Rack pairs within the groove"}</legend>
          <div className="pair-grid-fields">
            <NumberField label="Rack pairs across" value={recipe.pairs_across} onChange={pairs_across => update({ pairs_across: pairs_across ?? 0 })} />
            <NumberField label="Max block rows" value={recipe.max_block_rows} optional onChange={max_block_rows => update({ max_block_rows })} />
          </div>
          <label>Order pairs by<select value={recipe.pair_order} onChange={e => update({ pair_order: e.target.value as PairGridRules["pair_order"] })}>
            <option value="RACK_PAIR">Rack labels</option><option value="SOURCE">Source rack position</option><option value="DESTINATION">Destination rack position</option><option value="ROW_DISTANCE">Rack row separation</option></select></label>
          <label className="pair-grid-check"><input type="checkbox" checked={recipe.reverse_pairs} onChange={e => update({ reverse_pairs: e.target.checked })} />Reverse rack-pair order</label>
        </fieldset>
        {!scope && <details><summary>Groove grid limits</summary><div className="pair-grid-fields">
          <NumberField label="Groove columns" value={columns} onChange={n => setColumns(n ?? 0)} /><NumberField label="Groove layers" value={rows} onChange={n => setRows(n ?? 0)} />
        </div></details>}
      </div>}
      <p role="status" className="pair-grid-metrics"><strong>{layout.blocks.length} rack pairs · {layout.blockRows} block rows · {layout.height} bundle layers</strong>
        <span>{layout.width} × {layout.height} cells required · {layout.units.length} placed · {layout.unplaced.length} unplaced</span>
        {placement && <span>Section origin {sectionColumn(placement.position)}{placement.layer}</span>}</p>
      {layout.unrankedPairs > 0 && <small>{layout.unrankedPairs} rack pair(s) without the selected rack or row position follow the ranked pairs.</small>}
      {loading && <p role="status">Checking rack pairs for new cable lists…</p>}
      {lookupError && <p role="alert" className="routing-error">{lookupError}</p>}
      {problem && <p role="alert" className="routing-error">{problem}</p>}
      {layout.unplaced.length > 0 && !loading && <details className="pair-grid-unplaced" open><summary>{layout.unplaced.length} unplaced bundles · adjust the rules or grid limits</summary>
        <ul>{layout.unplaced.map(({ unit, reason }) => <li key={unit.unit_uid}>{unit.resolved_label}: {reason}</li>)}</ul></details>}
      {layout.blocks.length > 0 && <>
        <SectionGrid blocks={layout.blocks} width={layout.width} height={layout.height} columns={scope ? 1 : columns} rows={scope ? 1 : rows} selected={selected} onSelect={selectBlock} reversed={reversed} reference={reference} />
        <label>Inspect rack pair<select value={selected} onChange={e => selectBlock(layout.blocks.find(b => b.key === e.target.value))}>
          <option value="">Select a block</option>{layout.blocks.map((b, i) => <option key={b.key} value={b.key}>{i + 1}. {b.label} · {b.units.length} in block</option>)}</select></label>
      </>}
      {block && <fieldset className="pair-grid-block-detail"><legend>{block.label} · {block.width} × {block.height} cells</legend>
        {canManage && <><label className="pair-grid-check"><input type="checkbox" checked={!!override} onChange={e => updateOverride(e.target.checked ? recipe.inner : null)} />Use a different preset for this rack pair</label>
          {override && <ShapeControls shape={override} onChange={updateOverride} />}</>}
        <div className="pair-grid-bundles" style={{ gridTemplateColumns: `repeat(${block.width}, minmax(3rem, 1fr))`, gridTemplateRows: `repeat(${block.height}, minmax(2rem, auto))` }} aria-label={`Bundles inside ${block.label}`}>
          {block.units.map(unit => <button key={unit.unit_uid} type="button" aria-pressed={unit.unit_uid === activeUnit} title={unit.resolved_label}
            style={{gridRow: `${block.height - (unit.layer - block.layer) - unit.slot_height + 1} / span ${unit.slot_height}`,
              gridColumn: `${reversed ? block.width - (unit.position - block.position) - unit.slot_width + 1 : unit.position - block.position + 1} / span ${unit.slot_width}`}}
            onClick={() => { setActiveUnit(unit.unit_uid); onSelectUnit(unit); }}>{unit.resolved_label}</button>)}
        </div>
        <small>Bundle slots shown from the bottom up. Selecting a bundle opens its cable details.</small>
      </fieldset>}
      {!units.length && <p>No bundles in this groove yet.</p>}
    </div>
    <footer><small>{canManage ? "Apply stages the layout. Save the section order to keep the recipe and positions." : "Preview from the current bundle membership."}</small>
      {canManage && <button type="button" disabled={!units.length || !!problem || !!layout.unplaced.length || loading}
        onClick={() => onApply(combined, columns, rows, recipe)}>Apply to section draft</button>}</footer>
  </section>;
  return typeof document === "undefined" ? callout : createPortal(callout, host ?? document.body);
}
