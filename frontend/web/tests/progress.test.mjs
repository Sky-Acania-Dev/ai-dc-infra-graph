import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {build} from "esbuild";

const require = createRequire(import.meta.url);
const output = await build({entryPoints: [resolve("src/progress/progressCache.ts")], bundle: true, platform: "node", format: "cjs",
  packages: "external", define: {"import.meta.env": "{}"}, write: false, logLevel: "silent"});
function cache() {
  const module = {exports: {}};
  new Function("require", "module", "exports", output.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
function storage() {
  const values = new Map();
  globalThis.localStorage = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key)};
}
const scope = {project_uid: "LBB01", network: "back_end", connection: "t2-t1", hall: "", location: "all", cable_family: ""};
const report = version => ({groups: [], estimates: [], version, scope_token: "a".repeat(32)});
const update = (version, percent = 100) => ({version, updated_cables: 0, cell_update: {scope, milestone: "printed", total: 2,
  progress: {complete: 0, credit: 0}, estimate: {scope, milestone: "printed", percent, total: 2, scope_token: "a".repeat(32),
    changed_at: "2026-11-29T18:00:00Z", reported_by: "manager"}}});

test("cached reports survive reload and remain isolated by user and project", async () => {
  storage(); const first = cache(); const key = first.progressCacheKey("user:1", "LBB01");
  await first.loadProgressSnapshot(key, async () => report(5));
  const reloaded = cache();
  assert.equal(reloaded.readProgressSnapshot(key).report.version, 5);
  assert.equal(reloaded.readProgressSnapshot(first.progressCacheKey("user:2", "LBB01")), null);
  assert.equal(reloaded.readProgressSnapshot(first.progressCacheKey("user:1", "MSK01")), null);
});

test("tab switches reuse an in-flight load and confirmed saves start a new refresh", async () => {
  storage(); const api = cache(); const key = api.progressCacheKey("u", "P");
  let resolveOld, calls = 0;
  const fetcher = () => { calls++; return new Promise(resolve => {resolveOld = resolve;}); };
  const first = api.loadProgressSnapshot(key, fetcher);
  assert.equal(api.loadProgressSnapshot(key, fetcher), first);
  assert.equal(calls, 1);
  api.confirmProgressSave(key, update(8));
  const fresh = await api.loadProgressSnapshot(key, async () => { calls++; return report(8); });
  assert.equal(calls, 2); assert.equal(fresh.updates.length, 0);
  resolveOld(report(4)); await first;
  assert.equal(api.readProgressSnapshot(key).report.version, 8, "late report cannot overwrite newer data");
});

test("server-confirmed estimates remain visible until a report includes their save version", async () => {
  storage(); const api = cache(); const key = api.progressCacheKey("u", "P");
  await api.loadProgressSnapshot(key, async () => report(1));
  api.confirmProgressSave(key, update(10, 100));
  const stale = await api.loadProgressSnapshot(key, async () => report(5));
  assert.equal(stale.updates[0].estimate.percent, 100);
  assert.equal(stale.updates[0].progress.complete, 0, "tentative 100 never fabricates cable completions");
  await assert.rejects(api.loadProgressSnapshot(key, async () => { throw new Error("offline"); }));
  assert.equal(api.readProgressSnapshot(key).updates[0].version, 10, "failed refresh keeps confirmed values");
  assert.equal((await api.loadProgressSnapshot(key, async () => report(10))).updates.length, 0);
});

test("confirmation preserves exact server completion dates while summaries wait for refresh", async () => {
  storage(); const api = cache(); const key = api.progressCacheKey("u", "P");
  await api.loadProgressSnapshot(key, async () => report(2));
  const saved = update(9); saved.cell_update.estimate = null;
  saved.cell_update.progress = {complete: 2, credit: 2, dated_complete: 1, completed_at: "2026-11-28T14:00:00Z"};
  const current = api.confirmProgressSave(key, saved);
  assert.deepEqual(current.updates[0].progress, saved.cell_update.progress);
  assert.equal(current.report.version, 2, "cached project totals stay distinct from the confirmed cell");
});

test("a delayed save acknowledgement cannot replace a newer report or confirmation", async () => {
  storage(); const api = cache(); const key = api.progressCacheKey("u", "P");
  await api.loadProgressSnapshot(key, async () => report(10));
  assert.equal(api.confirmProgressSave(key, update(8, 22)).updates.length, 0);
  api.confirmProgressSave(key, update(14, 77));
  assert.equal(api.confirmProgressSave(key, update(12, 33)).updates[0].estimate.percent, 77);
});

test("storage failures, invalid JSON and expired caches do not break report loads", async () => {
  storage(); const api = cache(); const key = api.progressCacheKey("u", "P");
  localStorage.setItem(key, "broken JSON"); assert.equal(api.readProgressSnapshot(key), null);
  localStorage.setItem(key, JSON.stringify({savedAt: Date.now() - 8 * 86400000, data: {report: report(1), loadedAt: 1, updates: []}}));
  assert.equal(api.readProgressSnapshot(key), null);
  globalThis.localStorage = {getItem() {throw new Error("blocked");}, setItem() {throw new Error("quota");}};
  await api.loadProgressSnapshot(key, async () => report(3));
  assert.equal(api.readProgressSnapshot(key).report.version, 3);
});
