import type { CableClass, ReviewGroup } from "./types";

export const SUMMARY_FILTER_LABELS = {
  ROUTED: "Routed cables",
  UNROUTED: "Unrouted cables",
  DEFAULT: "Default routes",
  MANUAL: "Manual routes",
} as const;
export type RoutingSummaryFilter = keyof typeof SUMMARY_FILTER_LABELS;
export type CableLegendType = CableClass | "OTHER";
export type CableTypeFilter = readonly CableLegendType[];

export function toggleCableLegend(current: CableTypeFilter | null, type: CableLegendType, additive: boolean): CableTypeFilter | null {
  if (current?.includes(type)) {
    const remaining = current.filter(selected => selected !== type);
    return remaining.length ? remaining : null;
  }
  return additive && current ? [...current, type] : [type];
}

export function filterSummaryGroups(groups: ReviewGroup[], filter: RoutingSummaryFilter | null, cableTypes: CableTypeFilter | null = null) {
  if (!filter && !cableTypes) return groups;
  return groups.filter(group => {
    if (cableTypes && !cableTypes.includes(group.cable_class ?? "OTHER")) return false;
    if (!filter) return true;
    if (filter === "ROUTED") return Boolean(group.route);
    if (filter === "UNROUTED") return !group.route;
    // Saved manual assignments remain inspectable even if their chain is invalid.
    if (filter === "MANUAL") return group.route_source === "MANUAL";
    return group.route_source !== "MANUAL" && Boolean(group.route);
  });
}
