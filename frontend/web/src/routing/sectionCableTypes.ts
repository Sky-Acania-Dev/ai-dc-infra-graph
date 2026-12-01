import type { OrderUnit, PairGridRecipe, PairGridRules } from "./bundleOrderTypes";
import { defaultPairGrid } from "./pairGridLayout.ts";
import { locateSectionGroups, unitFits, type Footprint, type SectionGroup } from "./sectionRackPairs.ts";
import type { CableClass } from "./types";

export type SectionCableType = SectionGroup & { cableType: string | null; cableClass: CableClass | null; box: 1 | 2 };

export function sectionCableType(unit: OrderUnit): string | null {
  return unit.inventory_cable_type || unit.rack_pair?.cable_type || unit.cable_type || null;
}

export function sectionTypeKey(cableType: string | null, box: 1 | 2) {
  return cableType ? JSON.stringify([cableType, box]) : "mixed";
}

export function sectionCableTypes(units: OrderUnit[], columns: number, rows: number): SectionCableType[] {
  const splitTypes = new Set(units.filter(unit => unit.section_box === 2).map(sectionCableType));
  const groups = new Map<string, SectionCableType>();
  for (const unit of units) {
    const cableType = sectionCableType(unit);
    const box = cableType ? unit.section_box ?? 1 : 1;
    const key = sectionTypeKey(cableType, box);
    const group = groups.get(key) ?? {
      key, label: cableType ? `${cableType}${splitTypes.has(cableType) ? ` · Box ${box}` : ""}` : "Mixed or unspecified type",
      cableType, box, cableClass: null, units: [], bounds: null, interleaved: false,
    };
    group.units.push(unit);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const classes = new Set(group.units.map(unit => unit.cable_class).filter(Boolean));
    if (classes.size === 1) group.cableClass = classes.values().next().value ?? null;
  }
  return locateSectionGroups([...groups.values()], columns, rows);
}

export function rulesForCableType(recipe: PairGridRecipe | null, cableType: string | null, box: 1 | 2 = 1): PairGridRules {
  const rules = recipe?.cable_types?.find(entry => entry.cable_type === cableType && (entry.box ?? 1) === box)?.rules ?? recipe ?? defaultPairGrid;
  const { inner, bundle_order, reverse_bundles, pairs_across, max_block_rows, pair_order, reverse_pairs, overrides } = rules;
  return { inner, bundle_order, reverse_bundles, pairs_across, max_block_rows, pair_order, reverse_pairs, overrides };
}

export function setCableTypeRules(recipe: PairGridRecipe | null, cableType: string, rules: PairGridRules, box: 1 | 2 = 1): PairGridRecipe {
  const current = recipe ?? defaultPairGrid;
  return { ...current, cable_types: [...(current.cable_types ?? []).filter(entry => entry.cable_type !== cableType || (entry.box ?? 1) !== box),
    { cable_type: cableType, box, rules }].sort((a, b) => a.cable_type.localeCompare(b.cable_type) || (a.box ?? 1) - (b.box ?? 1)) };
}

export function clearCableTypeRules(recipe: PairGridRecipe | null, affected: OrderUnit[]): PairGridRecipe | null {
  if (!recipe?.cable_types) return null;
  const changed = new Set(affected.map(unit => sectionTypeKey(sectionCableType(unit), unit.section_box ?? 1)));
  const remaining = recipe.cable_types.filter(entry => !changed.has(sectionTypeKey(entry.cable_type, entry.box ?? 1)));
  return { ...recipe, cable_types: remaining };
}

/** Locate the new type box without changing the cells already occupied by other types. */
export function placeCableTypeGrid(
  width: number, height: number, columns: number, rows: number, fixed: Footprint[], previous: Footprint | null,
): { position: number; layer: number } | null {
  if (!unitFits({ position: 1, layer: 1, slot_width: width, slot_height: height }, columns, rows)) return null;
  const occupied = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1));
  for (const unit of fixed) {
    if (!unitFits(unit, columns, rows)) return null;
    for (let y = unit.layer; y < unit.layer + unit.slot_height; y++) {
      occupied[y].fill(1, unit.position, unit.position + unit.slot_width);
    }
  }
  for (let y = 1; y <= rows; y++) {
    for (let x = 1; x <= columns; x++) {
      occupied[y][x] += occupied[y - 1][x] + occupied[y][x - 1] - occupied[y - 1][x - 1];
    }
  }
  let best: { position: number; layer: number } | null = null, distance = Infinity;
  for (let layer = 1; layer <= rows - height + 1; layer++) {
    for (let position = 1; position <= columns - width + 1; position++) {
      const x = position + width - 1, y = layer + height - 1;
      const cells = occupied[y][x] - occupied[layer - 1][x] - occupied[y][position - 1] + occupied[layer - 1][position - 1];
      const candidate = Math.abs(layer - (previous?.layer ?? 1)) + Math.abs(position - (previous?.position ?? 1));
      if (!cells && candidate < distance) {
        best = { position, layer };
        distance = candidate;
      }
    }
  }
  return best;
}
