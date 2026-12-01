import { useId, type MouseEvent, type ReactNode } from "react";
import type { OrderUnit } from "./bundleOrderTypes";
import { CABLE_STYLES } from "./RouteStroke";
import { sectionColumn, unitFits, type Footprint, type SectionRackPair } from "./sectionRackPairs";
import { SectionCallout } from "./SectionCallout";
import type { SectionCableType } from "./sectionCableTypes";

export type SectionDrawing = {
  columns: number;
  rows: number;
  reversed: boolean;
  mode: "GRID" | "PHYSICAL";
  sides?: [string, string];
  columnStart?: number;
  layerStart?: number;
};

const LEFT = 24, TOP = 20, WIDTH = 248, HEIGHT = 100;
const unitColor = (unit: OrderUnit) => unit.cable_class ? CABLE_STYLES[unit.cable_class].color : "#64748b";
const unitType = (unit: OrderUnit) => unit.cable_class ? CABLE_STYLES[unit.cable_class].label :
  unit.inventory_cable_type ?? unit.rack_pair?.cable_type ?? unit.cable_type ?? "Cable bundle";

function plot({ columns, rows, reversed }: SectionDrawing) {
  const cellWidth = WIDTH / columns, cellHeight = HEIGHT / rows;
  return (unit: Footprint, inset = 0) => {
    const width = unit.slot_width * cellWidth, height = unit.slot_height * cellHeight;
    return {
      x: LEFT + (reversed ? columns - unit.position - unit.slot_width + 1 : unit.position - 1) * cellWidth + inset,
      y: TOP + (rows - unit.layer - unit.slot_height + 1) * cellHeight + inset,
      width: Math.max(0.5, width - 2 * inset), height: Math.max(0.5, height - 2 * inset),
    };
  };
}

function SectionGrid({ drawing, label, children, onPickCell }: {
  drawing: SectionDrawing; label: string; children: ReactNode;
  onPickCell?: (position: number, layer: number) => void;
}) {
  const gridId = useId();
  const { columns, rows, reversed, mode, sides, columnStart = 1, layerStart = 1 } = drawing;
  const cellWidth = WIDTH / columns, cellHeight = HEIGHT / rows;
  const columnStep = Math.ceil(columns / 14), layerStep = Math.ceil(rows / 8);
  const grid = mode === "GRID";
  function pickCell(event: MouseEvent<SVGRectElement>) {
    const svg = event.currentTarget.ownerSVGElement;
    const transform = event.currentTarget.getScreenCTM();
    if (!svg || !transform || !onPickCell) return;
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    const local = point.matrixTransform(transform.inverse());
    const column = Math.floor((local.x - LEFT) / cellWidth);
    const layer = rows - Math.floor((local.y - TOP) / cellHeight);
    if (column >= 0 && column < columns && layer >= 1 && layer <= rows) {
      onPickCell(columnStart - 1 + (reversed ? columns - column : column + 1), layerStart - 1 + layer);
    }
  }
  return <svg className="bundle-order-grid" viewBox="0 0 288 142" role="group" aria-label={label}>
    {grid && <defs><pattern id={gridId} x={LEFT} y={TOP} width={cellWidth} height={cellHeight} patternUnits="userSpaceOnUse">
      <path d={`M ${cellWidth} 0 H0 V${cellHeight}`} fill="none" stroke="#cbd5e1" strokeWidth={0.6} />
    </pattern></defs>}
    {sides && <>
      <text x={LEFT} y={13} fontSize={9}>{sides[reversed ? 1 : 0]}</text>
      <text x={LEFT + WIDTH} y={13} textAnchor="end" fontSize={9}>{sides[reversed ? 0 : 1]}</text>
    </>}
    <rect x={LEFT} y={TOP} width={WIDTH} height={HEIGHT} fill="#f8fafc" />
    <rect x={LEFT} y={TOP} width={WIDTH} height={HEIGHT} fill={grid ? `url(#${gridId})` : "transparent"}
      stroke="#94a3b8" strokeWidth={0.7} onClick={onPickCell ? pickCell : undefined} />
    {grid && Array.from({ length: columns }, (_, index) =>
      index % columnStep === 0 && <text key={index} x={LEFT + (index + 0.5) * cellWidth} y={133} textAnchor="middle" fontSize={8}>
        {sectionColumn(columnStart + (reversed ? columns - index - 1 : index))}
      </text>)}
    {grid && Array.from({ length: rows }, (_, index) =>
      index % layerStep === 0 && <text key={index} x={LEFT - 4} y={TOP + HEIGHT - (index + 0.5) * cellHeight + 3} textAnchor="end" fontSize={8}>
        {layerStart + index}
      </text>)}
    {children}
  </svg>;
}

function inDrawing(unit: Footprint, drawing: SectionDrawing): Footprint {
  return { ...unit, position: unit.position - (drawing.columnStart ?? 1) + 1, layer: unit.layer - (drawing.layerStart ?? 1) + 1 };
}

export function SectionGroupGrid({ drawing, groups, activeKey, onSelect, onPickCell, level = "rack-pair" }: {
  drawing: SectionDrawing; groups: Array<SectionRackPair | SectionCableType>; activeKey: string | null;
  onSelect: (key: string) => void; onPickCell?: (position: number, layer: number) => void;
  level?: "rack-pair" | "cable-type" | "rack-pair-detail";
}) {
  const rect = plot(drawing);
  const typeLevel = level === "cable-type";
  const label = typeLevel ? "Section grouped by cable type" : level === "rack-pair-detail" ? "Rack pairs inside this cable type" :
    drawing.mode === "GRID" ? `${drawing.columns} by ${drawing.rows} bundle-local ordering grid` :
    "Ordered bundle sectional projection; physical packing unverified";
  const groupName = (group: SectionRackPair | SectionCableType) => "cableType" in group ? `cable type ${group.label}` :
    group.rackPair ? `rack pair ${group.label}` : group.label;
  const hasInterleaving = groups.some(group => group.interleaved);
  const buttons = groups.map((group, index) => <button type="button" key={group.key}
    aria-haspopup={level === "rack-pair-detail" ? undefined : "dialog"} aria-pressed={group.key === activeKey}
    onClick={event => { event.currentTarget.focus({ preventScroll: true }); onSelect(group.key); }}>
    {typeLevel && "cableClass" in group && <i style={{ backgroundColor: group.cableClass ? CABLE_STYLES[group.cableClass].color : "#64748b" }} />}
    <span>{index + 1}. {group.label} · {group.units.length}{typeLevel ? group.units.length === 1 ? " bundle" : " bundles" : ""}</span>
  </button>);
  const grid = <SectionGrid drawing={drawing} label={label} onPickCell={onPickCell}>
      {groups.map((group, index) => {
        const { key, bounds, units, interleaved } = group;
        if (!bounds) return null;
        const envelope = rect(inDrawing(bounds, drawing), 0.5);
        const selected = key === activeKey;
        const badge = (geometry: ReturnType<typeof rect>, label: string) => geometry.width >= 10 && geometry.height >= 9 &&
          <text x={geometry.x + geometry.width / 2} y={geometry.y + geometry.height / 2 + 3} textAnchor="middle" className="rack-pair-box-label">{label}</text>;
        return <g key={key} role="button" tabIndex={0} aria-label={`Inspect ${groupName(group)}`}
          aria-haspopup={level === "rack-pair-detail" ? undefined : "dialog"} aria-pressed={selected}
          className={`rack-pair-section-box${typeLevel ? " cable-type-section-box" : ""}`}
          onClick={event => { event.currentTarget.focus({ preventScroll: true }); onSelect(key); }}
          onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(key); } }}>
          <title>{group.label} · {units.length} {units.length === 1 ? "bundle" : "bundles"}</title>
          {!interleaved && <rect {...envelope} className="rack-pair-envelope-hit"
            style={"cableClass" in group && group.cableClass ? { fill: CABLE_STYLES[group.cableClass].color } : undefined} />}
          {(!typeLevel || interleaved) && units.filter(unit => unitFits(inDrawing(unit, drawing), drawing.columns, drawing.rows)).map(unit => {
            const geometry = rect(inDrawing(unit, drawing), interleaved ? 0.5 : 1.5);
            return <g key={unit.unit_uid}>
              <rect {...geometry} fill={unitColor(unit)} fillOpacity={0.38}
                className={interleaved ? "rack-pair-envelope rack-pair-envelope-interleaved" : undefined} />
              {interleaved && badge(geometry, String(index + 1))}
            </g>;
          })}
          {!interleaved && <rect {...envelope} className="rack-pair-envelope" pointerEvents="none" />}
          {!interleaved && badge(envelope, envelope.width >= group.label.length * 4.6 + 6 ? group.label : String(index + 1))}
        </g>;
      })}
    </SectionGrid>;
  const useGroupBoxes = hasInterleaving && (typeLevel || level === "rack-pair-detail");
  return <>
    {!useGroupBoxes && grid}
    <small className="rack-pair-section-key">{drawing.mode === "GRID" ? "Columns A, B, C… · layer 1 at bottom" : "Projected cell order · physical packing unverified"}
      {groups.length > 0 && (typeLevel ? " · select a cable type" : " · select a box for bundles")}</small>
    {typeLevel || useGroupBoxes ? groups.length > 0 && <div className="rack-pair-section-index" aria-label={typeLevel ? "Cable type groups" : "Rack-pair groups"}>
      <div className="cable-type-section-index">{buttons}</div>
    </div> : groups.length > 0 && <details className="rack-pair-section-index"><summary>{groups.filter(group => "rackPair" in group && group.rackPair).length} rack pairs · box key</summary>
      {hasInterleaving && <small>Dashed outlines mark rack pairs with interleaved positions.</small>}
      <div>{buttons}</div>
    </details>}
    {useGroupBoxes && <details className="rack-pair-section-index" open={onPickCell ? true : undefined}>
      <summary>Show interleaved cell positions</summary>
      {grid}
    </details>}
  </>;
}

export function cropSection(drawing: SectionDrawing, bounds: Footprint | null): SectionDrawing | null {
  return bounds && { ...drawing, columns: bounds.slot_width, rows: bounds.slot_height, columnStart: bounds.position, layerStart: bounds.layer };
}

type BundleProps = {
  group: SectionRackPair; drawing: SectionDrawing; selected: string | null; onSelectUnit: (unit: OrderUnit) => void;
};

export function RackPairBundleContents({ group, drawing, selected, onSelectUnit }: BundleProps) {
  const localDrawing = cropSection(drawing, group.bounds);
  const rect = localDrawing && plot(localDrawing);
  const types = [...new Map(group.units.map(unit => [unitType(unit), unitColor(unit)])).entries()];
  return <>
    {localDrawing && rect ? <div className="rack-pair-section-enlarged">
      <SectionGrid drawing={localDrawing} label={`Section inside ${group.label}`}>
        {group.units.map((unit, index) => {
          if (!unitFits(unit, drawing.columns, drawing.rows)) return null;
          const geometry = rect(inDrawing(unit, localDrawing), 1.5);
          return <g key={unit.unit_uid} className="rack-pair-detail-box" role="button" tabIndex={0} aria-label={`Inspect bundle ${unit.resolved_label}`}
            aria-pressed={selected === unit.unit_uid} onClick={() => onSelectUnit(unit)}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelectUnit(unit); } }}>
            <title>{unit.resolved_label}</title>
            <rect {...geometry} fill={unitColor(unit)} fillOpacity={0.52} stroke={unitColor(unit)} />
            {geometry.width >= 12 && geometry.height >= 10 && <text x={geometry.x + geometry.width / 2} y={geometry.y + geometry.height / 2 + 3}
              textAnchor="middle" className="rack-pair-box-label">{index + 1}</text>}
          </g>;
        })}
      </SectionGrid>
    </div> : <p>No bundle footprint fits within the current grid.</p>}
    <div className="rack-pair-type-key" aria-label="Cable type legend">{types.map(([label, color]) => <span key={label}><i style={{ backgroundColor: color }} />{label}</span>)}</div>
    <div className="rack-pair-bundle-list" aria-label={`Bundles inside ${group.label}`}>
      {group.units.map((unit, index) => <button type="button" key={unit.unit_uid} aria-pressed={selected === unit.unit_uid} onClick={() => onSelectUnit(unit)}>
        <b>{index + 1}. {unit.resolved_label}</b>
        <small>{unit.cable_count ?? "Unknown"} cables · {sectionColumn(unit.position)}{unit.layer} · {unit.slot_width} × {unit.slot_height} cells</small>
      </button>)}
    </div>
  </>;
}

export function countSectionCables(units: OrderUnit[]) {
  return units.some(unit => unit.cable_count == null) ? "Cable count unavailable" :
    `${units.reduce((count, unit) => count + (unit.cable_count ?? 0), 0).toLocaleString()} cables`;
}

export function RackPairSectionDetail(props: BundleProps & { onClose: () => void; children: ReactNode }) {
  const { group, onClose, children } = props;
  return <SectionCallout title={group.rackPair ? `Rack pair ${group.label}` : group.label}
    summary={`${group.units.length} ${group.units.length === 1 ? "bundle" : "bundles"} · ${countSectionCables(group.units)}`} onClose={onClose}>
    <RackPairBundleContents {...props} />
    {children}
  </SectionCallout>;
}
