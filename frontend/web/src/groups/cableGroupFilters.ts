import type { EntityGroupRecord } from "../types";

export type RackEndpointFilter = { kind: "all" | "hall" | "racks"; hall_id: string; rack_uids: string[]; device_types: string[] };
export type CableGroupFilter = { version: 1; from_endpoint: RackEndpointFilter; to_endpoint: RackEndpointFilter; cable_types: string[]; direction: "either" | "a_to_z" };
export type CableGroupDefinition = { filter: CableGroupFilter; auto_update: boolean; included_cable_uids: string[]; excluded_cable_uids: string[] };
export type CableFilterOptions = { racks: Array<{uid: string; rack_id: string; hall_id: string}>; cable_types: string[]; device_types: string[] };
export type CableFilterPreview = { matching_cable_count: number; member_count: number; included_count: number; excluded_count: number };

export function emptyCableGroupFilter(): CableGroupFilter {
  const endpoint = (): RackEndpointFilter => ({kind: "all", hall_id: "", rack_uids: [], device_types: []});
  return {version: 1, from_endpoint: endpoint(), to_endpoint: endpoint(), cable_types: [], direction: "either"};
}

export function cableGroupDefinition(group: EntityGroupRecord): CableGroupDefinition | null {
  const value = group.metadata_json.cable_group_definition as CableGroupDefinition | undefined;
  return value?.filter?.version === 1 && value.filter.from_endpoint && value.filter.to_endpoint ? value : null;
}

export function isTrackerWorkGroup(group: EntityGroupRecord): boolean {
  return group.uid.startsWith(group.project_uid + ":CABLE-PROGRESS:") && Boolean(group.metadata_json.tracker_work_group);
}

export function cableFilterProblem(filter: CableGroupFilter): string | null {
  for (const [label, endpoint] of [["From", filter.from_endpoint], ["To", filter.to_endpoint]] as const) {
    if (endpoint.kind === "racks" && !endpoint.rack_uids.length) return `Choose at least one ${label.toLowerCase()} rack.`;
    if (endpoint.kind === "hall" && !endpoint.hall_id) return `Choose the ${label.toLowerCase()} data hall.`;
  }
  return null;
}

export function hallShortcuts(racks: CableFilterOptions["racks"]): string[] {
  const halls = new Set<string>();
  for (const rack of racks) {
    halls.add(rack.hall_id);
    const section = /^(.*)-\d+$/.exec(rack.hall_id);
    if (section) halls.add(section[1]);
  }
  return [...halls].sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
}

export function endpointSummary(endpoint: RackEndpointFilter): string {
  const racks = endpoint.kind === "all" ? "All racks" : endpoint.kind === "hall" ? `Racks in ${endpoint.hall_id}` : `${endpoint.rack_uids.length} selected racks`;
  return endpoint.device_types.length ? `${racks} · ${endpoint.device_types.join(", ")}` : racks;
}
