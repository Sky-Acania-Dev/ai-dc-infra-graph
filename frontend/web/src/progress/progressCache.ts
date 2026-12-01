import type { CellSaveResult, ConfirmedCellProgress, ProgressReport } from "./progressData";
import { sameCell } from "./progressData";

const PREFIX = "ai-dc-progress:v1:";
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 24;
type Entry<T> = { savedAt: number; data: T };
export type ConfirmedUpdate = ConfirmedCellProgress & { version: number };
export type ProgressSnapshot = { report: ProgressReport | null; updates: ConfirmedUpdate[]; loadedAt: number };
const memory = new Map<string, Entry<unknown>>();
const generations = new Map<string, number>();
const requests = new Map<string, { generation: number; promise: Promise<ProgressSnapshot> }>();

export function progressCacheKey(user: string, project: string) {
  return PREFIX + encodeURIComponent(user) + ":" + encodeURIComponent(project);
}

export function readProgressCache<T>(key: string, valid: (data: unknown) => boolean): Entry<T> | null {
  let entry = memory.get(key);
  if (!entry) {
    try { entry = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { /* Private/storage-disabled browsers use memory. */ }
  }
  if (!entry || !Number.isFinite(entry.savedAt) || Date.now() - entry.savedAt > MAX_AGE || !valid(entry.data)) return null;
  memory.set(key, entry);
  return entry as Entry<T>;
}

export function writeProgressCache<T>(key: string, data: T) {
  const entry = { savedAt: Date.now(), data };
  memory.delete(key); memory.set(key, entry);
  while (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value!);
  try {
    const keys = Object.keys(localStorage).filter(item => item.startsWith(PREFIX));
    if (keys.length >= MAX_ENTRIES && !keys.includes(key)) {
      const oldest = keys.sort((a, b) => {
        try { return JSON.parse(localStorage.getItem(a)!).savedAt - JSON.parse(localStorage.getItem(b)!).savedAt; } catch { return 0; }
      })[0];
      if (oldest) localStorage.removeItem(oldest);
    }
    localStorage.setItem(key, JSON.stringify(entry));
  } catch { /* Cache failures must never prevent reading or saving progress. */ }
  return entry;
}

function validSnapshot(value: unknown) {
  const snapshot = value as ProgressSnapshot | null;
  return !!snapshot && Number.isFinite(snapshot.loadedAt) && Array.isArray(snapshot.updates) &&
    (snapshot.report === null || (Array.isArray(snapshot.report?.groups) && Number.isFinite(snapshot.report?.version)));
}

export function readProgressSnapshot(key: string): ProgressSnapshot | null {
  return readProgressCache<ProgressSnapshot>(key, validSnapshot)?.data ?? null;
}

export function confirmProgressSave(key: string, result: CellSaveResult): ProgressSnapshot {
  const current = readProgressSnapshot(key) ?? { report: null, updates: [], loadedAt: 0 };
  generations.set(key, (generations.get(key) ?? 0) + 1);
  const update = result.cell_update;
  if (!update) return current;
  if (current.report && current.report.version >= result.version) return current;
  if (current.updates.some(row => row.version > result.version && row.milestone === update.milestone && sameCell(row.scope, update.scope))) return current;
  const updates = current.updates.filter(row => row.milestone !== update.milestone || !sameCell(row.scope, update.scope));
  updates.push({ ...update, version: result.version });
  const snapshot = { ...current, updates };
  writeProgressCache(key, snapshot);
  return snapshot;
}

export function loadProgressSnapshot(key: string, fetcher: () => Promise<ProgressReport>): Promise<ProgressSnapshot> {
  const generation = generations.get(key) ?? 0;
  const inFlight = requests.get(key);
  if (inFlight?.generation === generation) return inFlight.promise;
  const promise = fetcher().then(report => {
    const current = readProgressSnapshot(key);
    // A late response must not replace a newer report or discard a confirmed local save.
    const newest = current?.report && current.report.version > report.version ? current.report : report;
    const snapshot = { report: newest, loadedAt: newest === report ? Date.now() : current!.loadedAt,
      updates: (current?.updates ?? []).filter(update => update.version > newest.version) };
    writeProgressCache(key, snapshot);
    return snapshot;
  }).finally(() => { if (requests.get(key)?.promise === promise) requests.delete(key); });
  requests.set(key, { generation, promise });
  return promise;
}
