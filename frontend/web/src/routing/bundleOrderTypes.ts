import type { CableClass, CardinalDirection, SegmentSpan, Tier } from "./types";

export type SectionEnd = "SPAN" | "START" | "END";
export type RackPair = { source_cabinet_uid: string; destination_cabinet_uid: string; label: string; cable_type?: string | null };
export type PairGridShape = { columns: number; layers: number | null };
export type PairGridRules = {
  inner: PairGridShape; bundle_order: "TYPE" | "LABEL"; reverse_bundles: boolean;
  pairs_across: number; max_block_rows: number | null;
  pair_order: "RACK_PAIR" | "SOURCE" | "DESTINATION" | "ROW_DISTANCE"; reverse_pairs: boolean;
  overrides: Array<PairGridShape & { cabinet_uids: [string, string] }>;
};
export type PairGridRecipe = PairGridRules & {
  version: 1;
  cable_types?: Array<{ cable_type: string; box?: 1 | 2; rules: PairGridRules }> | null;
};
export type OrderUnit = {
  kind: "RACK_PAIR" | "CABLE_LIST"; cable_uids?: string[] | null;
  source_cabinet_uid?: string | null; destination_cabinet_uid?: string | null; cable_type?: string | null;
  layer: number; position: number; slot_width: number; slot_height: number; label?: string | null;
  section_box?: 2 | null;
  unit_uid: string; resolved_label: string; cable_count: number | null; review_group_uid?: string | null;
  membership_status?: string; cable_class?: CableClass | null; inventory_cable_type?: string | null;
  source_rack_position?: number | null; destination_rack_position?: number | null;
  source_row_station_in?: number | null; destination_row_station_in?: number | null;
  rack_pair?: RackPair | null;
};
export type OrderDraft = { expected_version: string; grid_columns: number; grid_rows: number; units: object[]; notes?: string | null; pair_grid?: PairGridRecipe | null };
export type BundleContents = {
  version: string; grid_columns: number; grid_rows: number; units: OrderUnit[]; status: string;
  bundle_placement_uid: string | null; defined_end: SectionEnd | null; inherited: boolean; errors: string[];
  reference: { column_1_direction: CardinalDirection; column_1_is_inner: boolean };
  notes?: string | null; assigned_cable_count?: number; unassigned_cable_count?: number | null;
  pair_grid?: PairGridRecipe | null;
};
export type SpineCoreProfile = { passage: "NORTH" | "SOUTH"; tray: "UPPER" | "LOWER"; outer_family: "A" | "C"; inner_family: "B" | "D";
  routed_spine_core_count: number; routed_by_family: Partial<Record<"A" | "B" | "C" | "D", number>>; lc_count: number; cat6_count: number };
export type SectionOrder = BundleContents & { span: SegmentSpan & { tier: Tier }; section_end: SectionEnd; width_in: number; group_count: number; cable_count: number; spine_core_profile?: SpineCoreProfile | null };
export type SectionOrderRequest = { span: SegmentSpan & { tier: Tier }; section_end: SectionEnd; contents?: OrderDraft };
