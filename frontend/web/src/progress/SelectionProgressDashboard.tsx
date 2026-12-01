import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ProgressValue } from "./ProgressValue";
import { ProgressEditor } from "./ProgressEditor";
import {
  addTotals, connectionName, emptyTotals, MILESTONES, NETWORKS, PROGRESS_API,
  type CableProgressSelection, type ProgressReport, type Totals, type WorkGroup,
} from "./progressData";
import "./cableProgress.css";

export function SelectionProgressDashboard({ project, selection, revision, canEdit, onSaved, onClose }: {
  project: string;
  selection: CableProgressSelection;
  revision: number | null;
  canEdit: boolean;
  onSaved: (version: number) => void;
  onClose: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);
  const [report, setReport] = useState<ProgressReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const previousFocus = document.activeElement;
    dialog.current?.focus();
    return () => { if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus(); };
  }, []);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) { event.preventDefault(); onClose(); }
    }
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onClose, saving]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setReport(null);
    setError(false);
    const { title, ...scope } = selection;
    void fetch(PROGRESS_API + "/selection", {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_uid: project, ...scope }),
    }).then(async response => {
      if (!response.ok) throw new Error("Cable progress request failed (" + response.status + ")");
      const result: ProgressReport = await response.json();
      if (!controller.signal.aborted) setReport(result);
    }).catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [project, selection, revision, refresh]);

  const { summary, groups } = useMemo(() => {
    const summary = emptyTotals();
    const groups = new Map<string, Totals & WorkGroup>();
    for (const bucket of report?.groups ?? []) {
      addTotals(summary, bucket);
      const key = bucket.network + ":" + bucket.connection;
      const group = groups.get(key) ?? { ...emptyTotals(), network: bucket.network, connection: bucket.connection };
      addTotals(group, bucket);
      groups.set(key, group);
    }
    return { summary, groups };
  }, [report]);

  return <section className="cp-dashboard cp-selection-overlay" ref={dialog} role="dialog"
    aria-labelledby={titleId} aria-busy={loading} tabIndex={-1}>
    <header className="cp-selection-heading">
      <div><span className="eyebrow">{t("progress.title")}</span><h2 id={titleId}>{selection.title}</h2></div>
      <div className="cp-selection-actions">
        {canEdit && report && summary.total > 0 && <button type="button" disabled={loading || saving}
          onClick={() => { setEditing(value => !value); setFeedback(""); }}>{t("progress.edit")}</button>}
        <button type="button" disabled={loading || saving} onClick={() => { setEditing(false); setRefresh(value => value + 1); }}>{t("progress.refresh")}</button>
        <button type="button" disabled={saving} onClick={onClose}>{t("common.close")}</button>
      </div>
    </header>
    <div className="cp-selection-content">
      {loading && <p role="status">{t("progress.loading")}</p>}
      {error && <p role="alert" className="cp-message">{t("progress.error")}</p>}
      {feedback && <p role="status" className="cp-message">{feedback}</p>}
      {report && <>
        <p className="cp-selection-total">{t("progress.linkTotal", { count: formatNumber(summary.total) })}</p>
        {summary.total > 0 ? <>
          {editing && canEdit && <ProgressEditor key={report.version} project={project} selection={selection} report={report}
            onSaving={setSaving} onCancel={() => setEditing(false)} onSaved={(version, updated) => {
              setEditing(false); setFeedback(t(updated === 1 ? "progress.savedOne" : "progress.saved", { count: formatNumber(updated) }));
              setRefresh(value => value + 1); onSaved(version);
            }} />}
          <div className="cp-summary" aria-label={t("progress.summary")}>
            {MILESTONES.map(key => <div className="cp-summary-item" key={key}>
              <span>{t("progress." + key)}</span><ProgressValue {...summary} milestone={key} />
            </div>)}
          </div>
          <p className="cp-definition">{t("progress.definition")}</p>
          <details className="cp-selection-groups">
            <summary>{t("progress.workGroups")}</summary>
            <div className="cp-table-scroll" tabIndex={0}>
              <table className="cp-table" aria-label={t("progress.workGroups")}>
                <thead><tr><th scope="col">{t("progress.connection")}</th><th scope="col">{t("progress.links")}</th>
                  {MILESTONES.map(key => <th scope="col" key={key}>{t("progress." + key)}</th>)}
                </tr></thead>
                {NETWORKS.map(network => {
                  const rows = [...groups.values()].filter(group => group.network === network);
                  if (!rows.length) return null;
                  return <tbody key={network}>
                    <tr className="cp-network-heading"><th scope="rowgroup" colSpan={MILESTONES.length + 2}>{t("progress.network." + network)}</th></tr>
                    {rows.map(group => <tr key={group.connection}>
                        <th scope="row">{connectionName(group.connection, t)}</th><td className="cp-count">{formatNumber(group.total)}</td>
                        {MILESTONES.map(key => <td className="cp-milestone" key={key}><ProgressValue {...group} milestone={key} /></td>)}
                      </tr>)}
                  </tbody>;
                })}
              </table>
            </div>
          </details>
        </> : <p className="cp-message">{t("progress.emptySelection")}</p>}
      </>}
    </div>
  </section>;
}
