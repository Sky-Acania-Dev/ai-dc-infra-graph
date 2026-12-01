import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { fetchPlannedFdpConnections } from "../api";
import { useI18n } from "../i18n";
import type { CabinetLayoutItem, PlannedFdpConnectionsResponse } from "../types";
import { ConnectionCard } from "./ConnectionCard";
import { PlannedFdpCircuitList } from "./PlannedFdpCircuitList";

export function PlannedFdpConnections({ cabinet }: { cabinet: CabinetLayoutItem }) {
  const { formatNumber, t } = useI18n();
  const [data, setData] = useState<PlannedFdpConnectionsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlannedFdpConnections(cabinet.cabinet_uid, controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [cabinet.cabinet_uid, attempt]);

  if (failed) return (
    <div role="alert">
      <p className="empty-state">{t("connections.fdpLoadFailed")}</p>
      <button type="button" className="mini-button" onClick={() => {
        setFailed(false);
        setAttempt(current => current + 1);
      }}>{t("connections.fdpRetry")}</button>
    </div>
  );
  if (!data) return <p className="empty-state" role="status">{t("common.loading", { target: t("connections.plannedFdpCircuits") })}</p>;
  if (!data.connections.length) return <p className="empty-state">{t("connections.fdpEmpty")}</p>;

  const showSummary = data.connections.length > 1;
  const cableTypeCounts: Record<string, number> = {};
  let totalCircuits = 0;
  for (const connection of data.connections) {
    totalCircuits += connection.total_circuits;
    for (const [type, count] of Object.entries(connection.cable_type_counts)) {
      cableTypeCounts[type] = (cableTypeCounts[type] ?? 0) + count;
    }
  }

  return (
    <>
      {showSummary && (
        <ConnectionCard title={t("connections.totalExternal")}
          metric={<span>{t("connections.fdpCount", { count: formatNumber(totalCircuits) })}</span>}
          subtitle={data.source_version} cableTypeCounts={cableTypeCounts} formatNumber={formatNumber}>
          <button type="button" className={`expand-button ${expanded ? "is-expanded" : "is-collapsed"}`}
            aria-expanded={expanded} onClick={() => setExpanded(current => !current)}>
            {expanded ? t("connections.collapsePeers") : t("connections.expandPeers", { count: formatNumber(data.connections.length) })}
          </button>
        </ConnectionCard>
      )}
      {(!showSummary || expanded) && data.connections.map(connection => (
        <ConnectionCard key={connection.target_cabinet_uid} title={connection.target_cabinet_uid}
          metric={<span>{t("connections.fdpCount", { count: formatNumber(connection.total_circuits) })}</span>}
          subtitle={[connection.target_category, connection.target_cabinet_group].filter(Boolean).join(" - ")}
          cableTypeCounts={connection.cable_type_counts} formatNumber={formatNumber}>
          <button type="button" className="detail-button" onClick={() => setTarget(connection.target_cabinet_uid)}>
            {t("connections.viewCables")}
          </button>
        </ConnectionCard>
      ))}
      {target && createPortal(
        <PlannedFdpCircuitList key={target} cabinetUid={cabinet.cabinet_uid}
          rackLabel={cabinet.rack_tag ?? cabinet.cabinet_id} targetCabinetUid={target} onClose={() => setTarget(null)} />,
        document.body,
      )}
    </>
  );
}
