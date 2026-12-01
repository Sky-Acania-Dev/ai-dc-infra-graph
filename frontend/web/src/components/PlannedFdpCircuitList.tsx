import { useEffect, useRef, useState } from "react";
import { fetchPlannedFdpCircuits } from "../api";
import { useI18n } from "../i18n";
import type { PlannedFdpCircuitPage } from "../types";

export function PlannedFdpCircuitList({ cabinetUid, rackLabel, targetCabinetUid, onClose }: {
  cabinetUid: string;
  rackLabel: string;
  targetCabinetUid: string;
  onClose: () => void;
}) {
  const { formatNumber, t } = useI18n();
  const [request, setRequest] = useState({ offset: 0 });
  const [page, setPage] = useState<PlannedFdpCircuitPage | null>(null);
  const [failed, setFailed] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => { closeButton.current?.focus(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlannedFdpCircuits(cabinetUid, targetCabinetUid, request.offset, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPage(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [cabinetUid, targetCabinetUid, request]);

  function loadPage(offset: number) {
    setPage(null);
    setFailed(false);
    setRequest({ offset });
  }

  return (
    <section className="cable-overlay" role="dialog" aria-label={t("connections.plannedFdpCircuits")}
      onKeyDown={event => { if (event.key === "Escape") onClose(); }}>
      <div className="overlay-header">
        <div>
          <span className="eyebrow">{t("connections.plannedFdpCircuits")}</span>
          <h2>{t("cable.routeTitle", { source: rackLabel, target: targetCabinetUid })}</h2>
          {page?.source_version && <div className="overlay-count">{page.source_version}</div>}
        </div>
        <button ref={closeButton} type="button" className="icon-button" onClick={onClose}
          aria-label={t("cable.closeDetails")}>X</button>
      </div>
      {failed && (
        <div role="alert" className="table-loading-state">
          <div>{t("connections.fdpLoadFailed")}</div>
          <button type="button" className="mini-button" onClick={() => loadPage(request.offset)}>{t("connections.fdpRetry")}</button>
        </div>
      )}
      {!page && !failed && <div className="table-loading-state" role="status">
        {t("common.loading", { target: t("connections.plannedFdpCircuits") })}
      </div>}
      {page && !page.total_circuits && <p className="empty-state">{t("connections.fdpEmpty")}</p>}
      {page && page.total_circuits > 0 && (
        <>
          <div className="table-pagination">
            <span className="table-pagination-range" aria-live="polite">{t("connections.fdpRange", {
              start: formatNumber(page.offset + 1), end: formatNumber(page.offset + page.circuits.length),
              total: formatNumber(page.total_circuits),
            })}</span>
            <div className="table-pagination-controls">
              <button type="button" disabled={!page.offset}
                onClick={() => loadPage(Math.max(0, page.offset - page.limit))}>{t("connections.fdpPrevious")}</button>
              <button type="button" disabled={page.offset + page.limit >= page.total_circuits}
                onClick={() => loadPage(page.offset + page.limit)}>{t("connections.fdpNext")}</button>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr>
                <th scope="col">{t("cable.column.type")}</th>
                <th scope="col">{t("connections.fdpLocalPort")}</th>
                <th scope="col">{t("connections.fdpSwitchPort")}</th>
                <th scope="col">{t("connections.fdpPeerPort")}</th>
                <th scope="col">{t("connections.fdpPeerSwitchPort")}</th>
              </tr></thead>
              <tbody>
                {page.circuits.map(circuit => (
                  <tr key={circuit.cable_uid}>
                    <td>{circuit.cable_type}</td>
                    <td>{circuit.fdp_port}</td>
                    <td>{circuit.switch_port_uid}</td>
                    <td>{circuit.peer_fdp_port}</td>
                    <td>{circuit.peer_switch_port_uid}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
