import { formatInches } from "./dimensions.ts";
import type { ReviewGroup } from "./types";
import { filterSummaryGroups, type RoutingSummaryFilter, type CableTypeFilter } from "./routingSummaryFilter.ts";

export function reviewPairKey(group: ReviewGroup) {
  return JSON.stringify([group.source_cabinet_uid ?? group.source_cabinet_id, group.destination_cabinet_uid ?? group.destination_cabinet_id].sort());
}
export function cabinetRouteGroups(groups: ReviewGroup[], cabinets?: ReadonlySet<string>) {
  return cabinets?.size ? groups.filter(group=>cabinets.has(group.source_cabinet_uid) || cabinets.has(group.destination_cabinet_uid)) : groups;
}
export function rackPairCards(scope: ReviewGroup[], all: ReviewGroup[], focusedKey: string | null, labels?: ReadonlyMap<string, string>) {
  const keys = new Set(scope.map(reviewPairKey));
  if (focusedKey) keys.add(focusedKey);
  const pairs = new Map<string, {key: string; label: string; groups: ReviewGroup[]}>();
  for (const group of all) {
    const key = reviewPairKey(group);
    if (!keys.has(key)) continue;
    if (!pairs.has(key)) {
      const ends = [labels?.get(group.source_cabinet_uid) ?? group.source_cabinet_id,
        labels?.get(group.destination_cabinet_uid) ?? group.destination_cabinet_id];
      pairs.set(key, {key, label: ends.sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).join(" ↔ "), groups: []});
    }
    pairs.get(key)!.groups.push(group);
  }
  return [...pairs.values()].sort((a,b)=>a.label.localeCompare(b.label,undefined,{numeric:true}) || a.key.localeCompare(b.key));
}
export function focusedRouteGroups(all: ReviewGroup[], groupUid: string | null, pairKey: string | null, cabinetUids?: ReadonlySet<string>, selectionGroupUids?: ReadonlySet<string> | null, summaryFilter: RoutingSummaryFilter | null = null, cableType: CableTypeFilter | null = null) {
  const groups = filterSummaryGroups(all, summaryFilter, cableType);
  return groupUid ? groups.filter(g=>g.uid === groupUid) : pairKey ? groups.filter(g=>reviewPairKey(g) === pairKey)
    : cabinetUids?.size ? cabinetRouteGroups(groups,cabinetUids)
    : selectionGroupUids != null ? groups.filter(g=>selectionGroupUids.has(g.uid)) : summaryFilter || cableType ? groups : [];
}
export function routeActionLabel(groups: ReviewGroup[]) {
  return groups.some(g=>g.route_source === "MANUAL") ? "Change route" : "Set route";
}
export function groupRouteSummary(group: ReviewGroup) {
  if (group.spine_core_design && (group.route_source !== "MANUAL" || group.spine_core_route_saved)) {
    const design = group.spine_core_design;
    const status = group.route?.method === "SCHEMATIC" ? group.spine_core_route_saved ? "Saved schematic route" : "Schematic route" :
      "Drawing matched · route unresolved";
    const tray = design.passage_tier == null ? "tray unspecified" : design.passage_tier === 1 ? "lower tray" : "upper tray";
    return `${status} · Family ${design.family} · ${design.passage} ${design.zone.toLowerCase()} · ${tray}${group.route ? ` · ${formatInches(group.route.planar_length_in)}` : ""}`;
  }
  const source = group.route_source === "MANUAL" ? `Manual r${group.manual_revision}${group.manual_status === "INVALID" ? " · INVALID" : ""}` : group.route ? "Suggested" : "Unrouted";
  return `${source} · Tier ${group.start_tier ?? 1} → Tier ${group.end_tier ?? 1}${group.route ? ` · ${formatInches(group.route.planar_length_in)}` : ""}`;
}
