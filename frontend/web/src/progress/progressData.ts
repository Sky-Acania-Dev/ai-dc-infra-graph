export const MILESTONES = ["printed", "labeled", "layout", "routed", "patched", "dressed"] as const;
export const NETWORKS = ["front_end", "back_end"] as const;
export const CONNECTIONS = ["t3-t2", "t2-t1", "t2-fdp", "t1-fdp", "t1-t0", "t0-node"];
export const PROGRESS_API = (import.meta.env.VITE_API_BASE_URL ?? "") + "/topology/cable-progress";

export type Milestone = typeof MILESTONES[number];
export type Network = typeof NETWORKS[number];
export type MilestoneProgress = {
  complete: number; credit: number; dated_complete?: number;
  completed_at?: string | null; updated_at?: string | null;
};
export type Totals = { total: number; milestones: Record<Milestone, MilestoneProgress> };
export type WorkGroup = { network: Network; connection: string };
export type GroupBucket = Totals & WorkGroup & { hall_a: string; hall_z: string; cable_family: string };
export type ProgressReport = { groups: GroupBucket[]; version: number; scope_token: string; estimates?: CellEstimate[] };
export type CellScope = WorkGroup & {
  project_uid: string; hall: string; location: "all" | "inside" | "cross"; cable_family: string;
  switch_uid?: string | null; peer_uid?: string | null; cable_type?: string | null;
  fdp_face?: string | null; construction_phase?: string | null;
};
export type CellEstimate = {
  scope: CellScope; milestone: Milestone; percent: number; total: number;
  scope_token: string; changed_at: string; reported_by: string;
};
export type CellReport = Totals & { version: number; scope_token: string; estimate: CellEstimate | null };
export type ConfirmedCellProgress = {
  scope: CellScope; milestone: Milestone; total: number; progress: MilestoneProgress; estimate: CellEstimate | null;
};
export type CellSaveResult = { version: number; updated_cables: number; cell_update?: ConfirmedCellProgress | null };

export function cellPercentNumber(percent: number, locale: string) {
  // A small unfinished remainder must never round up to a claim of 100% complete.
  if (percent < 100 && percent >= 99.995) return ">99.99";
  if (percent > 0 && percent < 0.005) return "<0.01";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(percent);
}

export function sameCell(a: CellScope, b: CellScope) {
  return (["project_uid", "network", "connection", "hall", "location", "cable_family", "switch_uid", "peer_uid",
    "cable_type", "fdp_face", "construction_phase"] as const).every(key => (a[key] ?? null) === (b[key] ?? null));
}

export function requestUid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

type RackPair = { source_cabinet_uid: string; destination_cabinet_uid: string; cable_type: string };
export type CableProgressSelection = { title: string } & (
  { cabinet_uids: string[] } | { cable_uids: string[] } | { rack_pairs: RackPair[] }
);

export function emptyTotals(): Totals {
  return { total: 0, milestones: {
    printed: { complete: 0, credit: 0 }, labeled: { complete: 0, credit: 0 },
    layout: { complete: 0, credit: 0 }, routed: { complete: 0, credit: 0 },
    patched: { complete: 0, credit: 0 }, dressed: { complete: 0, credit: 0 },
  } };
}

export function addTotals(target: Totals, source: Totals) {
  target.total += source.total;
  for (const key of MILESTONES) {
    target.milestones[key].complete += source.milestones[key].complete;
    target.milestones[key].credit += source.milestones[key].credit;
    target.milestones[key].dated_complete = (target.milestones[key].dated_complete ?? 0) + (source.milestones[key].dated_complete ?? 0);
    for (const field of ["completed_at", "updated_at"] as const) {
      const date = source.milestones[key][field];
      const previous = target.milestones[key][field];
      if (date && (!previous || Date.parse(date) > Date.parse(previous))) target.milestones[key][field] = date;
    }
  }
  return target;
}

export function connectionName(connection: string, t: (key: string, params?: Record<string, string | number>) => string) {
  if (connection === "other") return t("progress.other");
  const [left, right] = connection.split("-");
  const endpoint = (role: string) => role.startsWith("t") ? role.toUpperCase() : t("progress.role." + role);
  return t("progress.between", { left: endpoint(left), right: endpoint(right) });
}

export async function fetchProgress<T>(path: string, params: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const response = await fetch(PROGRESS_API + path + "?" + params.toString(), { signal });
  if (!response.ok) throw new Error("Cable progress request failed (" + response.status + ")");
  return response.json();
}
