import type { OrderUnit, PairGridRecipe, PairGridRules, PairGridShape } from "./bundleOrderTypes";

export const defaultPairGrid: PairGridRecipe = {
  version: 1, inner: { columns: 2, layers: null }, bundle_order: "TYPE", reverse_bundles: false,
  pairs_across: 3, max_block_rows: null, pair_order: "RACK_PAIR", reverse_pairs: false, overrides: [],
};

export type RackPairBlock = {
  key: string; cabinetUids: [string, string]; label: string; shape: PairGridShape;
  position: number; layer: number; width: number; height: number;
  blockColumn: number; blockRow: number; units: OrderUnit[]; overflow: boolean;
};
type Unplaced = { unit: OrderUnit; reason: string };
type PairGridLayout = {
  blocks: RackPairBlock[]; units: OrderUnit[]; unplaced: Unplaced[];
  width: number; height: number; blockRows: number; unrankedPairs: number; error?: string;
};

const natural = new Intl.Collator("en", { numeric: true });
const cellCount = (n: number) => Number.isInteger(n) && n >= 1 && n <= 64;
const offsets = (sizes: number[]) => { let n = 1; return sizes.map(size => { const start = n; n += size; return start; }); };
const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0);
export const pairKey = (uids: [string, string]) => JSON.stringify([...uids].sort());
const isLc = (unit: OrderUnit) => unit.cable_class === "LC" || unit.cable_class === "CROSS_SECTION_LC" || unit.cable_class === "LC_TRUNK_T2_T1_RO" ||
  /^(?:LC|CROSS_SECTION_LC)(?:$|[^a-z0-9])/i.test(unit.rack_pair?.cable_type ?? unit.cable_type ?? "");

/** One unit per inner slot, one pair per outer slot; track sizes accommodate real ordinal footprints. */
export function layoutPairGrid(input: OrderUnit[], recipe: PairGridRules, columns: number, rows: number): PairGridLayout {
  const result: PairGridLayout = { blocks: [], units: [], unplaced: [], width: 0, height: 0, blockRows: 0, unrankedPairs: 0 };
  if (![columns, rows, recipe.pairs_across, recipe.max_block_rows ?? 1, recipe.inner.columns, recipe.inner.layers ?? 1,
    ...recipe.overrides.flatMap(o => [o.columns, o.layers ?? 1])].every(cellCount)) {
    return { ...result, error: "Grid limits must be whole numbers from 1 to 64." };
  }
  const groups = new Map<string, { cabinetUids: [string, string]; label: string; units: OrderUnit[] }>();
  for (const unit of input) {
    const pair = unit.rack_pair;
    if (!pair || pair.source_cabinet_uid === pair.destination_cabinet_uid || unit.membership_status === "STALE") {
      result.unplaced.push({ unit, reason: "Needs an active, single rack pair. Use the flat editor for mixed-pair lists." });
      continue;
    }
    if (![unit.slot_width, unit.slot_height].every(cellCount)) {
      result.unplaced.push({ unit, reason: "Invalid bundle footprint." });
      continue;
    }
    const cabinetUids: [string, string] = [pair.source_cabinet_uid, pair.destination_cabinet_uid];
    cabinetUids.sort();
    const key = pairKey(cabinetUids);
    const group = groups.get(key) ?? { cabinetUids, label: pair.label, units: [] };
    group.units.push(unit); groups.set(key, group);
  }
  const overrides = new Map(recipe.overrides.map(o => [pairKey(o.cabinet_uids), o]));
  function orderValue(units: OrderUnit[]) {
    for (const unit of units) {
      const value = recipe.pair_order === "SOURCE" ? unit.source_rack_position : recipe.pair_order === "DESTINATION" ? unit.destination_rack_position
        : unit.source_row_station_in != null && unit.destination_row_station_in != null ? Math.abs(unit.source_row_station_in - unit.destination_row_station_in) : null;
      if (value != null) return value;
    }
    return null;
  }
  const pairs = [...groups.entries()].map(([key, group]) => ({ key, ...group, order: orderValue(group.units) }));
  if (recipe.pair_order !== "RACK_PAIR") result.unrankedPairs = pairs.filter(pair => pair.order == null).length;
  pairs.sort((a, b) => {
    const direction = recipe.reverse_pairs ? -1 : 1;
    if (recipe.pair_order !== "RACK_PAIR") {
      if ((a.order == null) !== (b.order == null)) return a.order == null ? 1 : -1;
      if (a.order != null && b.order != null && a.order !== b.order) return direction * (a.order - b.order);
    }
    return direction * (natural.compare(a.label, b.label) || a.key.localeCompare(b.key));
  });
  result.blockRows = Math.ceil(pairs.length / recipe.pairs_across);
  for (const [i, pair] of pairs.entries()) {
    const blockColumn = i % recipe.pairs_across + 1, blockRow = Math.floor(i / recipe.pairs_across) + 1;
    const shape = overrides.get(pair.key) ?? recipe.inner;
    // Fill from the bottom up, keeping LC at the top even when the secondary sort is reversed.
    const sorted = [...pair.units].sort((a, b) => Number(isLc(a)) - Number(isLc(b)) || (recipe.reverse_bundles ? -1 : 1) * (
      (recipe.bundle_order === "TYPE" ? natural.compare(a.rack_pair?.cable_type ?? "", b.rack_pair?.cable_type ?? "") : 0)
      || natural.compare(a.resolved_label, b.resolved_label) || a.unit_uid.localeCompare(b.unit_uid)));
    const layerCount = shape.layers ?? Math.ceil(sorted.length / shape.columns);
    const placed = sorted.slice(0, shape.columns * layerCount);
    for (const unit of sorted.slice(placed.length)) result.unplaced.push({ unit, reason: `${pair.label} exceeds its inner preset.` });
    // Keep spare slots in a fixed preset. An auto preset only reserves occupied tracks.
    const widths = Array<number>(shape.layers == null ? Math.min(shape.columns, placed.length) : shape.columns).fill(1);
    const heights = Array<number>(layerCount).fill(1);
    placed.forEach((u, j) => {
      const x = j % shape.columns, y = Math.floor(j / shape.columns);
      widths[x] = Math.max(widths[x], u.slot_width); heights[y] = Math.max(heights[y], u.slot_height);
    });
    const x = offsets(widths), y = offsets(heights);
    result.blocks.push({ key: pair.key, label: pair.label, cabinetUids: pair.cabinetUids, shape,
      width: total(widths), height: total(heights), position: 1, layer: 1, blockColumn, blockRow, overflow: false,
      units: placed.map((u, j) => ({ ...u, position: x[j % shape.columns], layer: y[Math.floor(j / shape.columns)] })) });
  }
  const widths = Array<number>(Math.min(recipe.pairs_across, pairs.length)).fill(0);
  const heights = Array<number>(result.blockRows).fill(0);
  for (const block of result.blocks) {
    widths[block.blockColumn - 1] = Math.max(widths[block.blockColumn - 1], block.width);
    heights[block.blockRow - 1] = Math.max(heights[block.blockRow - 1], block.height);
  }
  result.width = total(widths); result.height = total(heights);
  const x = offsets(widths), y = offsets(heights);
  for (const block of result.blocks) {
    block.position = x[block.blockColumn - 1]; block.layer = y[block.blockRow - 1];
    block.units = block.units.map(u => ({ ...u, position: u.position + block.position - 1, layer: u.layer + block.layer - 1 }));
    const exceedsRows = recipe.max_block_rows != null && block.blockRow > recipe.max_block_rows;
    block.overflow = exceedsRows || block.position + block.width - 1 > columns || block.layer + block.height - 1 > rows;
    if (block.overflow) for (const unit of block.units) result.unplaced.push({ unit, reason: exceedsRows ? "Exceeds the block-row limit." : "Its rack-pair block exceeds the groove grid." });
    else result.units.push(...block.units);
  }
  result.units.sort((a, b) => a.layer - b.layer || a.position - b.position || a.unit_uid.localeCompare(b.unit_uid));
  return result;
}
