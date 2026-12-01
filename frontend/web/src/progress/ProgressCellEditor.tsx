import { useContext, useEffect, useId, useRef, useState } from "react";
import { FdpRackLabels } from "../FdpRackLabels";
import { useI18n } from "../i18n";
import { ProgressValue } from "./ProgressValue";
import { ProgressSaveStatus, ProgressSpinner } from "./ProgressLoading";
import { cellPercentNumber, PROGRESS_API, requestUid, type CellReport, type CellSaveResult, type CellScope, type Milestone } from "./progressData";

type Cable = {
  uid: string; a_cabinet_uid: string; z_cabinet_uid: string; a_port_uid: string; z_port_uid: string;
  a_label: string | null; z_label: string | null; cable_type: string; percent: number;
};
const PAGE_SIZE = 50;

export function ProgressCellEditor({ scope, milestone, title, canManage, onClose, onSaved }: {
  scope: CellScope; milestone: Milestone; title: string; canManage: boolean;
  onClose: () => void; onSaved: (result: CellSaveResult, message: string) => void;
}) {
  const { t, formatNumber, locale } = useI18n();
  const labels = useContext(FdpRackLabels);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [report, setReport] = useState<CellReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveAction, setSaveAction] = useState("estimate");
  const [mode, setMode] = useState<"estimate" | "resolve">("estimate");
  const [percent, setPercent] = useState("");
  const [exceptions, setExceptions] = useState<Map<string, Cable>>(() => new Map());
  const [search, setSearch] = useState("");
  const [incomplete, setIncomplete] = useState(false);
  const [page, setPage] = useState(0);
  const [cables, setCables] = useState<{ rows: Cable[]; total: number } | null>(null);
  const [listError, setListError] = useState(false);
  const pending = useRef<{ signature: string; uid: string } | null>(null);
  const number = (value: number) => cellPercentNumber(value, locale);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setReport(null); setError(""); setConflict(false); setExceptions(new Map());
    void fetch(PROGRESS_API + "/cell", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope, milestone }),
    }).then(async response => {
      if (!response.ok) throw new Error();
      const result: CellReport = await response.json();
      if (controller.signal.aborted) return;
      setReport(result);
      setPercent(String(result.estimate?.percent ?? (result.total ? Number((100 * result.milestones[milestone].credit / result.total).toFixed(2)) : 0)));
    }).catch(() => { if (!controller.signal.aborted) setError(t("progress.error")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, milestone, refresh, t]);

  useEffect(() => {
    if (mode !== "resolve") return;
    const controller = new AbortController();
    setCables(null); setListError(false);
    // Debounce text searches, and cancel obsolete requests when filters/pages change.
    const timer = window.setTimeout(() => {
      void fetch(PROGRESS_API + "/cell/cables", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope, milestone, search, incomplete_only: incomplete, offset: page * PAGE_SIZE, limit: PAGE_SIZE }),
      }).then(async response => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) setCables(result);
      }).catch(() => { if (!controller.signal.aborted) setListError(true); });
    }, search ? 250 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [scope, milestone, mode, search, incomplete, page, refresh]);

  function toggle(cable: Cable) {
    setExceptions(current => {
      const next = new Map(current);
      if (next.has(cable.uid)) next.delete(cable.uid); else next.set(cable.uid, cable);
      return next;
    });
  }

  async function save(action: "estimate" | "complete" | "resolve" | "discard") {
    if (saving || !report || conflict) return;
    setSaveAction(action); setSaving(true); setError("");
    const body = { scope, milestone, action, percent: action === "estimate" ? Number(percent) : 0,
      exception_uids: action === "resolve" ? [...exceptions.keys()].sort() : [],
      expected_version: report.version, expected_total: report.total, scope_token: report.scope_token };
    const signature = JSON.stringify(body);
    if (pending.current?.signature !== signature) pending.current = { signature, uid: requestUid() };
    try {
      const response = await fetch(PROGRESS_API + "/cell", { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, request_uid: pending.current.uid }) });
      if (!response.ok) {
        if (response.status === 409) { setConflict(true); throw new Error(t("progress.saveConflict")); }
        throw new Error(t("progress.saveError"));
      }
      const result: CellSaveResult = await response.json();
      onSaved(result, t(action === "discard" ? "progress.cell.discarded" :
        action === "estimate" ? "progress.cell.estimateSaved" : "progress.cell.resolved",
      { count: formatNumber(result.updated_cables) }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("progress.saveError")); }
    finally { setSaving(false); }
  }

  const selected = [...exceptions.values()];
  const resolvedPercent = report?.total ? 100 * (report.total - selected.length + selected.reduce((sum, cable) =>
    sum + (cable.percent < 100 ? cable.percent / 100 : 0), 0)) / report.total : 0;
  const estimateStale = report?.estimate && report.estimate.scope_token !== report.scope_token;
  return <dialog className="cp-dashboard cp-cell-dialog" ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <header className="cp-heading">
      <div><h2 id={titleId}>{t("progress." + milestone)}</h2><p>{title}</p></div>
      <button type="button" disabled={saving} onClick={onClose}>{t("common.close")}</button>
    </header>
    <ProgressSaveStatus active={saving} action={saveAction} total={report?.total ?? 0} />
    {loading && <p role="status"><ProgressSpinner /> {t("progress.loading")}</p>}
    {error && <p role="alert" className="cp-message">{error}</p>}
    <div className="cp-cell-body">
      {report && <>
        <section className="cp-cell-baseline" aria-label={t("progress.cell.calculated")}>
          <strong>{t("progress.cell.calculated")}</strong>
          <span>{number(report.total ? 100 * report.milestones[milestone].credit / report.total : 0)}%</span>
          <ProgressValue {...report} milestone={milestone} />
        </section>
        {estimateStale && <p role="status" className="cp-message">{t("progress.cell.inventoryChanged")}</p>}
        {report.total > 0 && <form onSubmit={event => { event.preventDefault(); void save(mode); }}>
          <fieldset disabled={saving || loading || conflict}>
            <legend>{t("progress.cell.edit")}</legend>
            <label>{t("progress.cell.method")}
              <select value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
                <option value="estimate">{t("progress.cell.estimate")}</option>
                {canManage && <option value="resolve">{t("progress.cell.resolveExceptions")}</option>}
              </select>
            </label>
            {mode === "estimate" ? <>
              <label>{t("progress.cell.percent")}
                <input autoFocus type="number" min="0" max="100" step="0.01" required value={percent}
                  onChange={event => setPercent(event.target.value)} />
              </label>
              <p>{t(Number(percent) === 100 ? "progress.cell.completeScope" : "progress.cell.estimateScope", { count: formatNumber(report.total) })}</p>
            </> : <>
              <p>{t("progress.cell.exceptionScope", { count: formatNumber(report.total) })}</p>
              <p className="cp-cell-preview" role="status">{t("progress.cell.preview", {
                count: formatNumber(selected.length), percent: number(resolvedPercent) })}</p>
              <div className="cp-exception-list" aria-label={t("progress.cell.selected")}>
                {selected.map(cable => <button type="button" key={cable.uid} onClick={() => toggle(cable)}
                  aria-label={t("progress.cell.removeException", { cable: cable.uid })}>{cable.a_label || cable.uid} ×</button>)}
              </div>
              <div className="cp-controls">
                <label>{t("progress.cell.search")}<input type="search" value={search}
                  onChange={event => { setSearch(event.target.value); setPage(0); }} /></label>
                <label className="cp-checkbox"><input type="checkbox" checked={incomplete}
                  onChange={event => { setIncomplete(event.target.checked); setPage(0); }} />{t("progress.cell.incompleteOnly")}</label>
              </div>
              {listError ? <p role="alert">{t("progress.error")}</p> : !cables ? <p role="status">{t("progress.loading")}</p> : <>
                <div className="cp-exception-table"><table className="cp-table">
                  <thead><tr><th>{t("progress.cell.unfinished")}</th><th>{t("progress.cell.cable")}</th>
                    <th>{t("progress.cell.endpoints")}</th><th>{t("progress.cell.calculated")}</th></tr></thead>
                  <tbody>{cables.rows.map(cable => <tr key={cable.uid}>
                    <td><input type="checkbox" aria-label={t("progress.cell.exceptionFor", { cable: cable.uid })}
                      checked={exceptions.has(cable.uid)} onChange={() => toggle(cable)} /></td>
                    <th scope="row"><span title={cable.uid}>{cable.a_label || cable.uid}</span>
                      {cable.z_label && <small>{cable.z_label}</small>}<small>{cable.cable_type}</small></th>
                    <td><span title={cable.a_port_uid}>{labels.get(cable.a_cabinet_uid) ?? cable.a_cabinet_uid}</span>
                      <small title={cable.z_port_uid}>{labels.get(cable.z_cabinet_uid) ?? cable.z_cabinet_uid}</small>
                      <small>{cable.a_port_uid} → {cable.z_port_uid}</small></td>
                    <td>{number(cable.percent)}%</td>
                  </tr>)}</tbody>
                </table></div>
                {!cables.rows.length && <p>{t("progress.empty")}</p>}
                <nav className="cp-pagination" aria-label={t("progress.cell.pages")}>
                  <span>{formatNumber(cables.total)} {t("progress.links")}</span>
                  <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("progress.previous")}</button>
                  <button type="button" disabled={(page + 1) * PAGE_SIZE >= cables.total} onClick={() => setPage(page + 1)}>{t("progress.next")}</button>
                </nav>
              </>}
            </>}
            <div className="cp-selection-actions">
              <button type="submit">{t(saving ? "progress.saving" : mode === "resolve" ? "progress.cell.resolve" : "progress.cell.saveEstimate")}</button>
              {mode === "estimate" && Number(percent) === 100 && <button type="button" onClick={() => void save("complete")}>{t("progress.cell.completeAll")}</button>}
              {report.estimate && <button type="button" onClick={() => void save("discard")}>{t("progress.cell.useCalculated")}</button>}
            </div>
          </fieldset>
        </form>}
      </>}
      <button type="button" disabled={saving || loading} onClick={() => { setPage(0); setRefresh(value => value + 1); }}>{t("progress.refresh")}</button>
    </div>
  </dialog>;
}
