import type { OrderUnit } from "./bundleOrderTypes";
import { pairKey } from "./pairGridLayout.ts";

export type Footprint = { position: number; layer: number; slot_width: number; slot_height: number };
export type SectionGroup = {
  key: string;
  label: string;
  units: OrderUnit[];
  bounds: Footprint | null;
  interleaved: boolean;
};
export type SectionRackPair = SectionGroup & { rackPair: boolean };

export function sectionColumn(position: number): string {
  let label = "";
  for (let n = position; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}

export function unitFits(unit: Footprint, columns: number, rows: number) {
  const { position, layer, slot_width, slot_height } = unit;
  return [position, layer, slot_width, slot_height].every(n => Number.isInteger(n) && n >= 1) &&
    position + slot_width - 1 <= columns && layer + slot_height - 1 <= rows;
}

export function sectionRackPairs(units: OrderUnit[], columns: number, rows: number): SectionRackPair[] {
  const groups = new Map<string, SectionRackPair>();
  for (const unit of units) {
    const pair = unit.rack_pair;
    // Old rack-pair units can still carry the authoritative endpoints on the selector.
    const source = pair?.source_cabinet_uid ?? (unit.kind === "RACK_PAIR" ? unit.source_cabinet_uid : null);
    const destination = pair?.destination_cabinet_uid ?? (unit.kind === "RACK_PAIR" ? unit.destination_cabinet_uid : null);
    const rackPair = !!source && !!destination && source !== destination;
    const key = rackPair ? pairKey([source, destination]) : `unit:${unit.unit_uid}`;
    const label = pair?.label ?? (rackPair ? [source, destination].map(uid => uid.split(":").at(-1)).join(" ↔ ") : unit.resolved_label);
    const group = groups.get(key) ?? { key, label, rackPair, units: [], bounds: null, interleaved: false };
    group.units.push(unit);
    groups.set(key, group);
  }
  return locateSectionGroups([...groups.values()], columns, rows);
}

export function locateSectionGroups<T extends SectionGroup>(groups: T[], columns: number, rows: number): T[] {
  for (const group of groups) {
    for (const unit of group.units) {
      if (!unitFits(unit, columns, rows)) continue;
      const bounds = group.bounds;
      const position = Math.min(bounds?.position ?? unit.position, unit.position);
      const layer = Math.min(bounds?.layer ?? unit.layer, unit.layer);
      group.bounds = {
        position, layer,
        slot_width: Math.max((bounds?.position ?? 0) + (bounds?.slot_width ?? 0), unit.position + unit.slot_width) - position,
        slot_height: Math.max((bounds?.layer ?? 0) + (bounds?.slot_height ?? 0), unit.layer + unit.slot_height) - layer,
      };
    }
  }
  const ordered = groups.sort((a, b) =>
    (a.bounds?.layer ?? Infinity) - (b.bounds?.layer ?? Infinity) ||
    (a.bounds?.position ?? Infinity) - (b.bounds?.position ?? Infinity) || a.key.localeCompare(b.key));
  const cells = new Map<number, SectionGroup>();
  for (const group of ordered) {
    if (!group.bounds) continue;
    const { position, layer, slot_width, slot_height } = group.bounds;
    for (let y = layer; y < layer + slot_height; y++) {
      for (let x = position; x < position + slot_width; x++) {
        const cell = (y - 1) * columns + x;
        const previous = cells.get(cell);
        if (previous) previous.interleaved = group.interleaved = true;
        else cells.set(cell, group);
      }
    }
  }
  return ordered;
}
