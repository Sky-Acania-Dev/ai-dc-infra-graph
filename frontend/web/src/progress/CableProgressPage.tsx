import { Fragment, useContext, useEffect, useMemo, useState } from "react";
import { FdpRackLabels } from "../FdpRackLabels";
import { useI18n } from "../i18n";
import { ProgressValue } from "./ProgressValue";
import { ProgressCellEditor } from "./ProgressCellEditor";
import { ProgressSpinner } from "./ProgressLoading";
import { confirmProgressSave, loadProgressSnapshot, progressCacheKey, readProgressCache, readProgressSnapshot, writeProgressCache,
  type ConfirmedUpdate } from "./progressCache";
import {
  addTotals, connectionName, emptyTotals, fetchProgress, MILESTONES, NETWORKS, CONNECTIONS,
  cellPercentNumber, sameCell, type CellEstimate, type CellScope, type Milestone, type ProgressReport,
  type Network, type Totals, type WorkGroup,
} from "./progressData";
import "./cableProgress.css";

const PAGE_SIZE = 50;

type Location = "all" | "inside" | "cross";
type RackPairs = { rows: CableProgressRow[]; row_count: number };

export type CableProgressRow = Totals & {
  switch_uid: string;
  peer_uid: string;
  peer_tag: string | null;
  fdp_face: string | null;
  cable_type: string;
  construction_phase: string;
};

type CellEditing = {
  estimates: CellEstimate[]; canEdit: boolean;
  updates: ConfirmedUpdate[]; refreshing: boolean;
  onEdit: (scope: CellScope, milestone: Milestone, title: string) => void;
};

function ProgressCells({ totals, scope, title, estimates, updates, refreshing, canEdit, onEdit }: CellEditing & { totals: Totals; scope: CellScope; title: string }) {
  const { t, locale } = useI18n();
  const number = (value: number) => cellPercentNumber(value, locale);
  return <>{MILESTONES.map((key) => {
    const confirmed = updates.find(row => row.milestone === key && sameCell(row.scope, scope));
    const displayed = confirmed ? { total: confirmed.total, milestones: { ...totals.milestones, [key]: confirmed.progress } } : totals;
    const estimate = confirmed ? confirmed.estimate : estimates.find(row => row.milestone === key && sameCell(row.scope, scope));
    const content = estimate ? <span className="cp-value cp-tentative">
      <strong>{number(estimate.percent)}% <small>{t("progress.cell.tentative")}</small></strong>
      <small>{t("progress.cell.actualPercent", { percent: number(displayed.total ? 100 * displayed.milestones[key].credit / displayed.total : 0) })}</small>
      <span className="cp-meter" aria-hidden="true"><span style={{ width: estimate.percent + "%" }} /></span>
      <small>{t("progress.updatedOn", { date: new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(new Date(estimate.changed_at)) })}</small>
    </span> : <ProgressValue {...displayed} milestone={key} laterReported={estimates.some(row => sameCell(row.scope, scope) &&
      row.percent > 0 && MILESTONES.indexOf(row.milestone) > MILESTONES.indexOf(key)) || updates.some(row => sameCell(row.scope, scope) &&
        (row.progress.credit > 0 || (row.estimate?.percent ?? 0) > 0) && MILESTONES.indexOf(row.milestone) > MILESTONES.indexOf(key))} />;
    return <td className="cp-milestone" key={key}><span className="cp-cell-content">{canEdit ? <button type="button" className="cp-cell-button"
      aria-label={t("progress.cell.editFor", { milestone: t("progress." + key), group: title })}
      title={t("progress.cell.edit")} onClick={() => onEdit(scope, key, title)}>{content}</button> : content}
      {refreshing && <ProgressSpinner />}</span></td>;
  })}</>;
}

function RackPairList({ project, network, connection, hall, location, cableFamily, refresh, cacheKey, onOpenPair, ...editing }: WorkGroup & CellEditing & {
  project: string;
  hall: string;
  location: Location;
  cableFamily: string;
  refresh: string;
  cacheKey: string;
  onOpenPair: (row: CableProgressRow) => void;
}) {
  const { formatNumber, t } = useI18n();
  const fdpRackLabels = useContext(FdpRackLabels);
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<RackPairs | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const pairCacheKey = cacheKey + ":pairs:" + JSON.stringify([network, connection, hall, location, cableFamily, page]);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ project_uid: project, network, connection, hall, location,
      cable_family: cableFamily, offset: String(page * PAGE_SIZE), limit: String(PAGE_SIZE) });
    setLoading(true);
    setError(false);
    setResult(readProgressCache<RackPairs>(pairCacheKey, value => Array.isArray((value as RackPairs)?.rows))?.data ?? null);
    fetchProgress<RackPairs>("/rack-pairs", params, controller.signal)
      .then((data) => { if (!controller.signal.aborted) { writeProgressCache(pairCacheKey, data); setResult(data); } })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [project, network, connection, hall, location, cableFamily, page, refresh, pairCacheKey]);

  if (loading && !result) return <p role="status" className="cp-message"><ProgressSpinner /> {t("progress.loadingPairs")}</p>;
  if (error && !result) return <p role="alert" className="cp-message">{t("progress.error")}</p>;
  if (!result?.rows.length) return <p className="cp-message">{t("progress.noPairs")}</p>;
  return (
    <section className="cp-drilldown" aria-label={t("progress.rackPairs")}>
      {error && <p role="alert" className="cp-message">{t("progress.cacheError")}</p>}
      <div className="cp-pair-heading"><h3>{t("progress.rackPairs")}</h3>
        <span>{t("progress.range", {
          from: formatNumber(page * PAGE_SIZE + 1), to: formatNumber(page * PAGE_SIZE + result.rows.length), total: formatNumber(result.row_count),
        })}</span>
      </div>
      <div className="cp-pair-scroll" tabIndex={0}>
        <table className="cp-table cp-pair-table" aria-label={t("progress.rackPairs")}>
          <thead><tr>
            <th scope="col">{t("progress.rack")}</th><th scope="col">{t("progress.peerRack")}</th>
            <th scope="col">{t("cable.column.type")}</th><th scope="col">{t("progress.links")}</th>
            {MILESTONES.map((key) => <th scope="col" key={key}>{t("progress." + key)}</th>)}
            <th scope="col">{t("progress.detail")}</th>
          </tr></thead>
          <tbody>{result.rows.map((row) => (
            <tr key={JSON.stringify([row.switch_uid, row.peer_uid, row.fdp_face, row.cable_type, row.construction_phase])}>
              <th scope="row">{fdpRackLabels.get(row.switch_uid) ?? row.switch_uid}</th>
              <td><strong>{fdpRackLabels.get(row.peer_uid) ?? row.peer_tag ?? row.peer_uid}</strong>{row.fdp_face && <small>{t("progress.face", { face: row.fdp_face })}</small>}</td>
              <td>{row.cable_type}</td>
              <td className="cp-count">{formatNumber(row.total)}</td>
              <ProgressCells totals={row} {...editing} refreshing={loading || editing.refreshing} scope={{ project_uid: project, network, connection, hall, location, cable_family: cableFamily,
                switch_uid: row.switch_uid, peer_uid: row.peer_uid, fdp_face: row.fdp_face, cable_type: row.cable_type, construction_phase: row.construction_phase }}
                title={(fdpRackLabels.get(row.switch_uid) ?? row.switch_uid) + " → " + (fdpRackLabels.get(row.peer_uid) ?? row.peer_uid) +
                  (row.fdp_face ? " · " + t("progress.face", { face: row.fdp_face }) : "") + " · " + row.cable_type} />
              <td><button type="button" onClick={() => onOpenPair(row)}>{t("progress.viewCables")}</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {result.row_count > PAGE_SIZE && <nav className="cp-pagination" aria-label={t("progress.pagination")}>
        <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("progress.previous")}</button>
        <button type="button" disabled={(page + 1) * PAGE_SIZE >= result.row_count} onClick={() => setPage(page + 1)}>{t("progress.next")}</button>
      </nav>}
    </section>
  );
}

export function CableProgressPage({ project, cacheUser, revision, canEdit, canManage, onSaved, onOpenPair }: {
  project: string;
  cacheUser: string;
  revision: number | null;
  canEdit: boolean;
  canManage: boolean;
  onSaved: (version: number) => void;
  onOpenPair: (row: CableProgressRow) => void;
}) {
  const { formatNumber, locale, t } = useI18n();
  const cacheKey = progressCacheKey(cacheUser, project);
  const [snapshot, setSnapshot] = useState(() => readProgressSnapshot(cacheKey));
  const buckets = snapshot?.report?.groups ?? [];
  const estimates = snapshot?.report?.estimates ?? [];
  const updates = snapshot?.updates ?? [];
  const [editingCell, setEditingCell] = useState<{ scope: CellScope; milestone: Milestone; title: string } | null>(null);
  const [feedback, setFeedback] = useState("");
  const [selection, setSelection] = useState<{ hall: string; location: Location }>({ hall: "", location: "all" });
  const [cableFamily, setCableFamily] = useState("");
  const [collapsedNetworks, setCollapsedNetworks] = useState<ReadonlySet<Network>>(() => new Set());
  const [openedGroup, setOpenedGroup] = useState<string | null>(null);
  const [request, setRequest] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    // Let an in-flight report populate the cache even if the user changes tabs.
    void loadProgressSnapshot(cacheKey, () => fetchProgress<ProgressReport>("", new URLSearchParams({ project_uid: project })))
      .then(next => { if (active) setSnapshot(next); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [project, cacheKey, request, revision]);

  const cableFamilies = useMemo(() => new Set(buckets.map((row) => row.cable_family)), [buckets]);
  const halls = useMemo(() => [...new Set(buckets.flatMap((row) => [row.hall_a, row.hall_z]))].sort(), [buckets]);
  const { summary, locations, groups } = useMemo(() => {
    const summary = emptyTotals();
    const locations = new Map<string, Totals>();
    const groups = new Map<string, Totals & WorkGroup>();
    for (const bucket of buckets) {
      if (cableFamily && cableFamily !== bucket.cable_family) continue;
      const cross = bucket.hall_a !== bucket.hall_z;
      const location = cross ? "cross" : bucket.hall_a;
      locations.set(location, addTotals(locations.get(location) ?? emptyTotals(), bucket));
      if (selection.location === "cross" && !cross) continue;
      if (selection.location === "inside" && (cross || bucket.hall_a !== selection.hall)) continue;
      addTotals(summary, bucket);
      const key = bucket.network + ":" + bucket.connection;
      const group = groups.get(key) ?? { ...emptyTotals(), network: bucket.network, connection: bucket.connection };
      addTotals(group, bucket);
      groups.set(key, group);
    }
    return { summary, locations, groups };
  }, [buckets, cableFamily, selection]);

  function selectLocation(hall: string, location: Location) {
    setSelection({ hall, location });
    setOpenedGroup(null);
  }

  function toggleNetwork(network: Network) {
    setCollapsedNetworks((current) => {
      const next = new Set(current);
      if (next.has(network)) next.delete(network);
      else next.add(network);
      return next;
    });
    setOpenedGroup((group) => group?.startsWith(network + ":") ? null : group);
  }

  function hallName(hall: string) {
    if (project !== "LBB01") return hall;
    return hall === "DH1" ? t("progress.sharedDh1") : hall.replace(/^DH1-([1-5])$/, "DH$1");
  }

  function locationCard(hall: string, location: Location, label: string, totals: Totals) {
    const active = selection.hall === hall && selection.location === location;
    return <button key={hall || location} type="button" className="cp-location-card" aria-pressed={active}
      onClick={() => selectLocation(hall, location)}>
      <span>{label}</span>
      <strong>{formatNumber(totals.total)}</strong>
      <small>{t("progress.links")}</small>
    </button>;
  }

  const allLocations = [...locations.values()].reduce(addTotals, emptyTotals());
  const activeLocation = selection.location === "cross" ? t("progress.crossHall") :
    selection.location === "inside" ? t("progress.withinHall", { hall: hallName(selection.hall) }) : t("progress.allLocations");

  if (loading && !buckets.length) {
    return <section className="cp-dashboard" aria-label={t("progress.title")}><p role="status"><ProgressSpinner /> {t("progress.loading")}</p></section>;
  }

  return (
    <section className="cp-dashboard" aria-label={t("progress.title")}>
      <div className="cp-heading">
        <div><h2>{activeLocation}</h2><p>{t("progress.linkTotal", { count: formatNumber(summary.total) })}</p></div>
        <button type="button" onClick={() => setRequest((current) => current + 1)} disabled={loading}>
          {t(loading ? "progress.loading" : "progress.refresh")}
        </button>
      </div>
      {loading && <p className="cp-refresh-status" role="status"><ProgressSpinner /> {t(updates.length ? "progress.refreshingSaved" : "progress.refreshing")}
        {snapshot?.loadedAt ? <small>{t("progress.cachedOn", { date: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }).format(snapshot.loadedAt) })}</small> : null}</p>}
      {error && <p className="cp-message" role="alert">{t(snapshot?.report ? "progress.cacheError" : "progress.error")}</p>}
      {feedback && <p className="cp-message" role="status">{feedback}</p>}
      <div className="cp-summary" aria-label={t("progress.summary")}>
        {MILESTONES.map((key) => <div className="cp-summary-item" key={key}>
          <span>{t("progress." + key)}</span><span className="cp-cell-content"><ProgressValue {...summary} milestone={key} />{loading && <ProgressSpinner />}</span>
        </div>)}
      </div>
      <p className="cp-definition">{t("progress.definition")}</p>
      {canEdit && <p className="cp-definition">{t("progress.cell.hint")}</p>}
      <div className="cp-locations" role="group" aria-label={t("progress.locations")}>
        {locationCard("", "all", t("progress.allLocations"), allLocations)}
        {halls.map((hall) => locationCard(hall, "inside", t("progress.withinHall", { hall: hallName(hall) }), locations.get(hall) ?? emptyTotals()))}
        {locationCard("", "cross", t("progress.crossHall"), locations.get("cross") ?? emptyTotals())}
      </div>
      <div className="cp-controls">
        <h3>{t("progress.workGroups")}</h3>
        <label>{t("progress.cableFamily")}
          <select aria-label={t("progress.cableFamily")} value={cableFamily} onChange={(event) => { setCableFamily(event.target.value); setOpenedGroup(null); }}>
            <option value="">{t("progress.allTypes")}</option>
            {["ib", "lc", "cat6", "other"].filter((family) => cableFamilies.has(family)).map((family) => (
              <option key={family} value={family}>{t("progress.family." + family)}</option>
            ))}
          </select>
        </label>
      </div>
      {groups.size > 0 ? (
        <div className="cp-table-scroll" tabIndex={0} aria-label={t("progress.workGroups")}>
          <table className="cp-table" aria-label={t("progress.workGroups")}>
            <thead><tr>
              <th scope="col">{t("progress.connection")}</th><th scope="col">{t("progress.links")}</th>
              {MILESTONES.map((key) => <th scope="col" key={key}>{t("progress." + key)}</th>)}
            </tr></thead>
            {NETWORKS.map((network) => {
              const networkGroups = [...groups.values()].filter((group) => group.network === network).sort((a, b) => {
                const rank = (connection: string) => (CONNECTIONS.indexOf(connection) + 1) || CONNECTIONS.length + 1;
                return rank(a.connection) - rank(b.connection) || a.connection.localeCompare(b.connection);
              });
              if (!networkGroups.length) return null;
              const expanded = !collapsedNetworks.has(network);
              return <tbody key={network}>
                <tr className="cp-network-heading"><th scope="rowgroup" colSpan={MILESTONES.length + 2}>
                  <button type="button" aria-expanded={expanded} onClick={() => toggleNetwork(network)}>
                    <span aria-hidden="true">{expanded ? "▾" : "▸"}</span> {t("progress.network." + network)}
                  </button>
                </th></tr>
                {expanded && networkGroups.map((group) => {
                  const key = group.network + ":" + group.connection;
                  const open = openedGroup === key;
                  return <Fragment key={key}>
                    <tr className="cp-work-row">
                      <th scope="row"><button type="button" aria-expanded={open} onClick={() => setOpenedGroup(open ? null : key)}>
                        <span aria-hidden="true">{open ? "▾" : "▸"}</span> {connectionName(group.connection, t)}
                      </button></th>
                      <td className="cp-count">{formatNumber(group.total)}</td>
                      <ProgressCells totals={group} scope={{ project_uid: project, network, connection: group.connection,
                        hall: selection.hall, location: selection.location, cable_family: cableFamily }}
                        title={activeLocation + " · " + t("progress.network." + network) + " · " + connectionName(group.connection, t) +
                          " · " + t(cableFamily ? "progress.family." + cableFamily : "progress.allTypes")}
                        estimates={estimates} updates={updates} refreshing={loading} canEdit={canEdit} onEdit={(scope, milestone, title) => setEditingCell({ scope, milestone, title })} />
                    </tr>
                    {open && <tr><td colSpan={MILESTONES.length + 2}>
                      <RackPairList project={project} network={network} connection={group.connection} hall={selection.hall}
                        location={selection.location} cableFamily={cableFamily} refresh={request + ":" + revision} cacheKey={cacheKey} onOpenPair={onOpenPair}
                        estimates={estimates} updates={updates} refreshing={loading} canEdit={canEdit} onEdit={(scope, milestone, title) => setEditingCell({ scope, milestone, title })} />
                    </td></tr>}
                  </Fragment>;
                })}
              </tbody>;
            })}
          </table>
        </div>
      ) : !loading && !error && <p className="cp-message">{t("progress.empty")}</p>}
      {editingCell && canEdit && <ProgressCellEditor {...editingCell} canManage={canManage} onClose={() => setEditingCell(null)}
        onSaved={(result, message) => { setSnapshot(confirmProgressSave(cacheKey, result)); setEditingCell(null); setFeedback(message);
          setRequest(value => value + 1); onSaved(result.version); }} />}
    </section>
  );
}

