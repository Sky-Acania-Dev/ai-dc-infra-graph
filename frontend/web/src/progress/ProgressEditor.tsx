import { useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ProgressSaveStatus } from "./ProgressLoading";
import {
  connectionName, MILESTONES, PROGRESS_API, requestUid,
  type CableProgressSelection, type Milestone, type ProgressReport,
} from "./progressData";

export function ProgressEditor({ project, selection, report, onSaved, onCancel, onSaving }: {
  project: string; selection: CableProgressSelection; report: ProgressReport;
  onSaved: (version: number, updated: number) => void; onCancel: () => void; onSaving: (saving: boolean) => void;
}) {
  const { t, formatNumber } = useI18n();
  const [groupKey, setGroupKey] = useState("");
  const [milestone, setMilestone] = useState<Milestone>("printed");
  const [value, setValue] = useState("100");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<{ signature: string; uid: string } | null>(null);
  const groups = useMemo(() => {
    const result = new Map<string, { network: string; connection: string; total: number }>();
    for (const row of report.groups) {
      const key = row.network + ":" + row.connection;
      const group = result.get(key) ?? { network: row.network, connection: row.connection, total: 0 };
      group.total += row.total;
      result.set(key, group);
    }
    return result;
  }, [report]);
  const group = groups.get(groupKey);
  const total = group?.total ?? report.groups.reduce((sum, row) => sum + row.total, 0);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setError("");
    setSaving(true); onSaving(true);
    const { title, ...scope } = selection;
    const body = {
      selection: { project_uid: project, ...scope }, milestone,
      percent: value === "a" || value === "z" ? 50 : Number(value),
      side: value === "a" || value === "z" ? value : null,
      network: group?.network ?? null, connection: group?.connection ?? null,
      expected_version: report.version, expected_total: total, scope_token: report.scope_token,
    };
    const signature = JSON.stringify(body);
    if (pending.current?.signature !== signature) pending.current = { signature, uid: requestUid() };
    try {
      const response = await fetch(PROGRESS_API + "/selection", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, request_uid: pending.current.uid }),
      });
      if (!response.ok) {
        setError(t(response.status === 409 ? "progress.saveConflict" : "progress.saveError"));
        return;
      }
      const result: { version: number; updated_cables: number } = await response.json();
      pending.current = null;
      onSaved(result.version, result.updated_cables);
    } catch {
      setError(t("progress.saveError"));
    } finally { setSaving(false); onSaving(false); }
  }

  return <form className="cp-editor" onSubmit={save} aria-label={t("progress.edit")}>
    <ProgressSaveStatus active={saving} action="resolve" total={total} />
    <fieldset disabled={saving}>
      <legend>{t("progress.edit")}</legend>
      <label>{t("progress.applyTo")}
        <select aria-label={t("progress.applyTo")} value={groupKey} onChange={event => setGroupKey(event.target.value)}>
          <option value="">{t("progress.entireSelection")}</option>
          {[...groups.entries()].map(([key, group]) => <option key={key} value={key}>
            {t("progress.network." + group.network)} · {connectionName(group.connection, t)}
          </option>)}
        </select>
      </label>
      <label>{t("progress.milestone")}
        <select aria-label={t("progress.milestone")} value={milestone} onChange={event => { setMilestone(event.target.value as Milestone); setValue("100"); }}>
          {MILESTONES.map(key => <option key={key} value={key}>{t("progress." + key)}</option>)}
        </select>
      </label>
      <label>{t(milestone === "dressed" ? "progress.percent" : "progress.newStatus")}
        {milestone === "dressed" ? <input aria-label={t("progress.percent")} type="number" min="0" max="100" step="0.01" required value={value} onChange={event => setValue(event.target.value)} /> :
          <select aria-label={t("progress.newStatus")} value={value} onChange={event => setValue(event.target.value)}>
            <option value="0">{t("progress.notComplete")}</option>
            {milestone === "patched" && <>
              <option value="a">{t("progress.aTerminated")}</option><option value="z">{t("progress.zTerminated")}</option>
            </>}
            <option value="100">{t("progress.complete")}</option>
          </select>}
      </label>
      <p>{t("progress.bulkScope", { count: formatNumber(total) })}</p>
      <div className="cp-selection-actions">
        <button type="submit">{t(saving ? "progress.saving" : "progress.save")}</button>
        <button type="button" onClick={onCancel}>{t("progress.cancel")}</button>
      </div>
    </fieldset>
    {error && <p role="alert" className="cp-message">{error}</p>}
  </form>;
}
