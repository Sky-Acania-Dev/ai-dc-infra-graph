import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { updateCable, type UpdateCablePayload } from "../api";
import type { CabinetCableDetail, CableDetailResponse, CableProgressPhase, CableProgressPhaseDefinition, OperationResponse, TopologyEnums } from "../types";
import { useI18n } from "../i18n";
import { FdpRackLabels } from "../FdpRackLabels";
import type { SelectionGesture, SelectionMode } from "../App";
import { ViewerScaleSlider } from "./ViewerScaleSlider";

type CableDetailOverlayProps = {
  cableDetail: CableDetailResponse | null;
  isLoading: boolean;
  routeLabel: { source: string; target: string } | null;
  selectedCableUid: string | null;
  selectedCableUids: Set<string>;
  selectionMode: SelectionMode;
  canEdit: boolean;
  expectedVersion: number | null;
  topologyEnums: TopologyEnums | null;
  onClose: () => void;
  onPageRequest?: (offset: number, limit: (typeof PAGE_SIZE_OPTIONS)[number]) => void;
  onSelectCable: (cable: CabinetCableDetail, gesture: SelectionGesture) => void;
  onSelectCableRange: (cableUids: string[], anchorCableUid: string, gesture: SelectionGesture) => void;
  onSetCableSelection: (cableUids: string[], primaryCableUid: string | null) => void;
  onCableUpdated: (response: OperationResponse) => void;
  selectorLabel?: string | null;
  onAddSelectedToGroup?: () => void;
  onToggleGroupMembership?: (cableUid: string) => void;
  canAddSelectedToGroup?: boolean;
  groupMemberCounts?: Map<string, number>;
  selectedGroupCount?: number;
  selectorMessage?: string | null;
};

type SortDirection = "asc" | "desc";
type ChangeStatus = "green" | "yellow" | "red" | "cyan" | "replaced";
type CableColumnKey =
  | "uid"
  | "cable_type"
  | "status"
  | "construction_phase"
  | "progress"
  | "length_meters"
  | "group"
  | "a_port_uid"
  | "z_port_uid"
  | "a_optic"
  | "z_optic"
  | "note";
type CableColumn = {
  key: CableColumnKey;
  label: string;
};
type NumericRange = { min: number; max: number };
type RangeFilter = NumericRange;
const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
type CableTableScale = "xs" | "s" | "m" | "l" | "xl" | "xxl" | "xxxl";
const CABLE_TABLE_SCALE_STEPS: Array<{ value: CableTableScale; label: string; fontSize: number }> = [
  { value: "xs", label: "10", fontSize: 10 },
  { value: "s", label: "11", fontSize: 11 },
  { value: "m", label: "12", fontSize: 12 },
  { value: "l", label: "13", fontSize: 13 },
  { value: "xl", label: "14", fontSize: 14 },
  { value: "xxl", label: "15", fontSize: 15 },
  { value: "xxxl", label: "16", fontSize: 16 },
];

const COLUMNS: Array<CableColumn & { labelKey: string }> = [
  { key: "uid", label: "Cable ID", labelKey: "cable.column.uid" },
  { key: "cable_type", label: "Type", labelKey: "cable.column.type" },
  { key: "status", label: "Status", labelKey: "cable.column.status" },
  { key: "construction_phase", label: "Construction Phase", labelKey: "cable.column.constructionPhase" },
  { key: "progress", label: "Progress", labelKey: "cable.column.progress" },
  { key: "length_meters", label: "Length (m)", labelKey: "cable.column.lengthMeters" },
  { key: "group", label: "Group", labelKey: "cable.column.group" },
  { key: "a_port_uid", label: "A Port", labelKey: "cable.column.aPort" },
  { key: "z_port_uid", label: "Z Port", labelKey: "cable.column.zPort" },
  { key: "a_optic", label: "A Optic", labelKey: "cable.column.aOptic" },
  { key: "z_optic", label: "Z Optic", labelKey: "cable.column.zOptic" },
  { key: "note", label: "Note", labelKey: "cable.column.note" },
];

export function CableDetailOverlay({
  cableDetail,
  isLoading,
  routeLabel,
  selectedCableUid,
  selectedCableUids,
  selectionMode,
  canEdit,
  expectedVersion,
  topologyEnums,
  onClose,
  onPageRequest,
  onSelectCable,
  onSelectCableRange,
  onSetCableSelection,
  onCableUpdated,
  selectorLabel,
  onAddSelectedToGroup,
  onToggleGroupMembership,
  canAddSelectedToGroup = false,
  groupMemberCounts,
  selectedGroupCount = 0,
  selectorMessage,
}: CableDetailOverlayProps) {
  const {
    formatCableProgressPhaseName,
    formatCableProgressStep,
    formatCableStatus,
    formatConstructionPhase,
    formatNumber,
    t,
  } = useI18n();
  const [sortKey, setSortKey] = useState<CableColumnKey>("cable_type");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [filters, setFilters] = useState<Partial<Record<CableColumnKey, string[]>>>({});
  const [rangeFilters, setRangeFilters] = useState<Partial<Record<CableColumnKey, RangeFilter>>>({});
  const [filterText, setFilterText] = useState<Partial<Record<CableColumnKey, string>>>({});
  const [openFilterColumn, setOpenFilterColumn] = useState<CableColumnKey | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZE_OPTIONS)[number]>(25);
  const [tableScale, setTableScale] = useState<CableTableScale>("m");
  const [changeFilters, setChangeFilters] = useState<Record<ChangeStatus, boolean>>({ green: true, yellow: true, cyan: true, red: true, replaced: true });
  const debouncedFilterText = useDebouncedValue(filterText, 500);
  const fdpRackLabels = useContext(FdpRackLabels);
  const formatPortLabel = useMemo(() => {
    const logicalPorts = new Map<string, string>();
    for (const cable of cableDetail?.cables ?? []) {
      if (cable.a_cabinet_uid && cable.a_port_name) {
        const rack = fdpRackLabels.get(cable.a_cabinet_uid);
        if (rack) logicalPorts.set(cable.a_port_uid, rack + " · " + cable.a_port_name);
      }
      if (cable.z_cabinet_uid && cable.z_port_name) {
        const rack = fdpRackLabels.get(cable.z_cabinet_uid);
        if (rack) logicalPorts.set(cable.z_port_uid, rack + " · " + cable.z_port_name);
      }
    }
    return (uid: string) => {
      const logicalLabel = logicalPorts.get(uid);
      if (logicalLabel) return logicalLabel;
      if (!fdpRackLabels.size) return uid;
      const [hall, rack, ...port] = uid.split(":");
      const label = fdpRackLabels.get(hall + ":" + rack);
      return label ? label + " · " + (port[0] === "0" ? port.slice(1) : port).join(":") : uid;
    };
  }, [cableDetail, fdpRackLabels]);
  const serverTotalRows =
    cableDetail && "total_cables" in cableDetail && typeof cableDetail.total_cables === "number" ? cableDetail.total_cables : null;
  const serverLimit =
    cableDetail && "limit" in cableDetail && typeof cableDetail.limit === "number" && PAGE_SIZE_OPTIONS.includes(cableDetail.limit as (typeof PAGE_SIZE_OPTIONS)[number])
      ? (cableDetail.limit as (typeof PAGE_SIZE_OPTIONS)[number])
      : null;
  const serverOffset = cableDetail && "offset" in cableDetail && typeof cableDetail.offset === "number" ? cableDetail.offset : 0;
  const isServerPaged = Boolean(onPageRequest && serverTotalRows !== null);
  const uniqueValues = useMemo(() => {
    const values: Partial<Record<CableColumnKey, string[]>> = {};
    if (!cableDetail) return values;
    for (const column of COLUMNS) {
      values[column.key] = [
        ...new Set(cableDetail.cables.map((cable) => columnValue(cable, column.key)).map((value) => value || "(blank)")),
      ].sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" }));
    }
    return values;
  }, [cableDetail]);
  const filteredUniqueValues = useMemo(() => {
    const values: Partial<Record<CableColumnKey, string[]>> = {};
    for (const column of COLUMNS) {
      const text = (debouncedFilterText[column.key] ?? "").trim().toLowerCase();
      values[column.key] = (uniqueValues[column.key] ?? []).filter((value) =>
        displayValue(value, column.key, formatCableStatus, formatConstructionPhase, formatPortLabel).toLowerCase().includes(text),
      );
    }
    return values;
  }, [debouncedFilterText, formatCableStatus, formatConstructionPhase, formatPortLabel, uniqueValues]);
  const numericRanges = useMemo(() => {
    const ranges: Partial<Record<CableColumnKey, NumericRange>> = {};
    if (!cableDetail) return ranges;
    for (const column of COLUMNS) {
      if (!isNumericColumn(column.key)) continue;
      const values = cableDetail.cables
        .map((cable) => numericColumnValue(cable, column.key))
        .filter((value): value is number => value !== null && value > 0);
      if (!values.length) continue;
      ranges[column.key] = { min: Math.min(...values), max: Math.max(...values) };
    }
    return ranges;
  }, [cableDetail]);
  const visibleCables = useMemo(() => {
    if (!cableDetail) return [];
    return cableDetail.cables
      .filter((cable) => changeFilters[cable.change_status ?? "green"])
      .filter((cable) =>
        COLUMNS.every((column) => {
          const selectedValues = filters[column.key];
          if (!selectedValues) return true;
          if (selectedValues.length === 0) return false;
          return selectedValues.includes(columnValue(cable, column.key) || "(blank)");
        }) &&
        COLUMNS.every((column) => {
          if (!isNumericColumn(column.key)) return true;
          const filter = rangeFilters[column.key];
          if (!filter) return true;
          const value = numericColumnValue(cable, column.key);
          if (value === null) return false;
          return value >= filter.min && value <= filter.max;
        }),
      )
      .slice()
      .sort((left, right) => {
        const leftValue = String(left[sortKey] ?? "");
        const rightValue = String(right[sortKey] ?? "");
        const result = leftValue.localeCompare(rightValue, undefined, { numeric: true, sensitivity: "base" });
        return sortDirection === "asc" ? result : -result;
      });
  }, [cableDetail, changeFilters, filters, rangeFilters, sortDirection, sortKey]);
  const effectivePageSize = isServerPaged ? serverLimit ?? pageSize : pageSize;
  const totalRows = isServerPaged ? serverTotalRows ?? visibleCables.length : visibleCables.length;
  const pageCount = Math.max(1, Math.ceil(totalRows / effectivePageSize));
  const normalizedPage = isServerPaged ? Math.floor(serverOffset / effectivePageSize) + 1 : Math.min(page, pageCount);
  const pageStartIndex = isServerPaged ? serverOffset : (normalizedPage - 1) * effectivePageSize;
  const pagedCables = isServerPaged ? visibleCables : visibleCables.slice(pageStartIndex, pageStartIndex + effectivePageSize);
  const currentCableUidSet = useMemo(() => new Set(cableDetail?.cables.map((cable) => cable.uid) ?? []), [cableDetail]);
  const selectedCables = useMemo(
    () => cableDetail?.cables.filter((cable) => selectedCableUids.has(cable.uid)) ?? [],
    [cableDetail, selectedCableUids],
  );
  const selectedCurrentCableUids = useMemo(
    () => [...selectedCableUids].filter((uid) => currentCableUidSet.has(uid)),
    [currentCableUidSet, selectedCableUids],
  );
  const visibleCableUids = useMemo(() => visibleCables.map((cable) => cable.uid), [visibleCables]);
  const selectedVisibleCount = visibleCableUids.filter((uid) => selectedCableUids.has(uid)).length;
  const areAllVisibleSelected = visibleCableUids.length > 0 && selectedVisibleCount === visibleCableUids.length;
  const isGroupSelector = selectedGroupCount > 0 && Boolean(groupMemberCounts || selectorLabel || onAddSelectedToGroup);
  const actionableSelectedCableUids = selectedCurrentCableUids.filter((uid) => {
    if (!groupMemberCounts || selectedGroupCount <= 0) return true;
    const membershipCount = groupMemberCounts.get(uid) ?? 0;
    return selectionMode === "remove" ? membershipCount > 0 : membershipCount < selectedGroupCount;
  });
  const canApplySelectedToGroup = canAddSelectedToGroup && actionableSelectedCableUids.length > 0;
  const selectorStatusLabel = selectedCableUids.size > 0
    ? `${formatNumber(selectedCableUids.size)} ${selectedCableUids.size === 1 ? "cable is" : "cables are"} selected`
    : selectorLabel;

  useEffect(() => {
    if (isServerPaged) return;
    setPage(1);
  }, [cableDetail, filters, isServerPaged, rangeFilters, sortDirection, sortKey]);

  useEffect(() => {
    if (!cableDetail) return;
    const staleSelection = [...selectedCableUids].some((uid) => !currentCableUidSet.has(uid));
    if (staleSelection) onSetCableSelection(selectedCurrentCableUids, selectedCurrentCableUids.at(-1) ?? null);
  }, [cableDetail, currentCableUidSet, onSetCableSelection, selectedCableUids, selectedCurrentCableUids]);

  useEffect(() => {
    if (isServerPaged) return;
    if (page > pageCount) setPage(pageCount);
  }, [isServerPaged, page, pageCount]);

  if (!cableDetail && !isLoading) return null;
  const tableFontSize = CABLE_TABLE_SCALE_STEPS.find((step) => step.value === tableScale)?.fontSize ?? 12;
  const overlayStyle = { "--cable-table-font-size": `${tableFontSize}px` } as CSSProperties;
  const sourceLabel =
    routeLabel?.source ?? (cableDetail ? ("source_device_uid" in cableDetail ? cableDetail.source_device_uid : cableDetail.source_cabinet_uid) : "");
  const targetLabel =
    routeLabel?.target ?? (cableDetail ? ("target_device_uid" in cableDetail ? cableDetail.target_device_uid : cableDetail.target_cabinet_uid) : "");

  function toggleSort(columnKey: CableColumnKey) {
    if (sortKey === columnKey) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(columnKey);
    setSortDirection("asc");
  }

  function setColumnFilter(columnKey: CableColumnKey, value: string, checked: boolean) {
    const allValues = uniqueValues[columnKey] ?? [];
    setFilters((current) => {
      const existing = current[columnKey] ?? allValues;
      const nextValues = checked ? [...new Set([...existing, value])] : existing.filter((item) => item !== value);
      return {
        ...current,
        [columnKey]: nextValues.length === allValues.length ? undefined : nextValues,
      };
    });
  }

  function selectAllVisibleCables() {
    if (!visibleCableUids.length || areAllVisibleSelected) return;
    const nextSelection = [...new Set([...selectedCableUids, ...visibleCableUids])];
    onSetCableSelection(nextSelection, visibleCableUids[0] ?? nextSelection.at(-1) ?? null);
  }

  function deselectAllVisibleCables() {
    if (!visibleCableUids.length || selectedVisibleCount === 0) return;
    const visibleSet = new Set(visibleCableUids);
    const nextSelection = [...selectedCableUids].filter((uid) => !visibleSet.has(uid));
    onSetCableSelection(nextSelection, nextSelection.at(-1) ?? null);
  }

  function handleCableRowClick(cable: CabinetCableDetail, event: MouseEvent<HTMLTableRowElement>) {
    if (isCableEditTarget(event.target)) return;
    event.preventDefault();
    const gesture = { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey };
    if (event.shiftKey && selectionMode !== "single" && selectedCableUid) {
      const anchorIndex = visibleCableUids.indexOf(selectedCableUid);
      const currentIndex = visibleCableUids.indexOf(cable.uid);
      if (anchorIndex >= 0 && currentIndex >= 0) {
        const [start, end] = anchorIndex < currentIndex ? [anchorIndex, currentIndex] : [currentIndex, anchorIndex];
        onSelectCableRange(visibleCableUids.slice(start, end + 1), cable.uid, gesture);
        return;
      }
    }
    onSelectCable(cable, gesture);
  }

  function setVisibleColumnFilter(columnKey: CableColumnKey, shouldIncludeVisible: boolean) {
    const allValues = uniqueValues[columnKey] ?? [];
    const visibleValues = filteredUniqueValues[columnKey] ?? [];
    setFilters((current) => {
      const currentSelected = current[columnKey] ?? allValues;
      const visibleSet = new Set(visibleValues);
      const selectedSet = new Set(currentSelected);
      if (shouldIncludeVisible) {
        for (const value of visibleValues) selectedSet.add(value);
      } else {
        for (const value of visibleValues) selectedSet.delete(value);
      }
      const nextValues = allValues.filter((value) => selectedSet.has(value));
      return {
        ...current,
        [columnKey]: nextValues.length === allValues.length ? undefined : nextValues,
      };
    });
  }

  return (
    <div className={`cable-overlay selection-mode-${selectionMode}`} onClick={() => setOpenFilterColumn(null)} style={overlayStyle}>
      <div className="overlay-header">
        <div>
          <span className="eyebrow">{t("cable.details")}</span>
          <h2>
            {t("cable.routeTitle", { source: sourceLabel, target: targetLabel })}
          </h2>
          <div className="overlay-count">
            {cableDetail
              ? `${t("cable.countVisible", {
                  visible: formatNumber(visibleCables.length),
                  total: formatNumber(totalRows),
                })}${selectedVisibleCount ? ` � ${formatNumber(selectedVisibleCount)} selected on this page` : ""}`
              : t("common.loading", { target: t("cable.details") })}
          </div>
          {selectorStatusLabel ? (
            <div className="selector-summary">
              <span>{selectorStatusLabel}</span>
              <button disabled={!visibleCableUids.length || areAllVisibleSelected} onClick={() => selectAllVisibleCables()} type="button">
                Select all
              </button>
              <button disabled={!visibleCableUids.length || selectedVisibleCount === 0} onClick={() => deselectAllVisibleCables()} type="button">
                Deselect all
              </button>
              {onAddSelectedToGroup ? (
                <button disabled={!canApplySelectedToGroup} onClick={onAddSelectedToGroup} type="button">
                  {selectionMode === "remove" ? "Remove selected" : "Add selected"}
                </button>
              ) : null}
            </div>
          ) : null}
          {selectorMessage ? <div className="selector-feedback">{selectorMessage}</div> : null}
          {selectedCables.length > 1 ? (
            <CableSelectionSummary cables={selectedCables} formatNumber={formatNumber} />
          ) : null}
        </div>
        <div className="overlay-actions">
          <ViewerScaleSlider
            label={t("viewer.tableScale")}
            onChange={setTableScale}
            steps={CABLE_TABLE_SCALE_STEPS.map((step) => ({ value: step.value, label: step.label }))}
            value={tableScale}
          />
          <button className="icon-button" onClick={onClose} aria-label={t("cable.closeDetails")}>
            X
          </button>
        </div>
      </div>
      {isLoading && !cableDetail ? (
        <div className="table-loading-state">
          <div>{t("common.loading", { target: t("cable.details") })}</div>
        </div>
      ) : null}
      {cableDetail ? (
        <>
      <PaginationBar
        formatNumber={formatNumber}
        onPageChange={(nextPage) => {
          if (isServerPaged && onPageRequest) onPageRequest((nextPage - 1) * effectivePageSize, effectivePageSize);
          else setPage(nextPage);
        }}
        onPageSizeChange={(nextPageSize) => {
          setPageSize(nextPageSize);
          setPage(1);
          if (isServerPaged && onPageRequest) onPageRequest(0, nextPageSize);
        }}
        page={normalizedPage}
        pageCount={pageCount}
        pageSize={effectivePageSize}
        startIndex={pageStartIndex}
        totalRows={totalRows}
      />
      <ChangeStatusFilter
        filters={changeFilters}
        onChange={(status, checked) => setChangeFilters((current) => ({ ...current, [status]: checked }))}
      />
      <div className="table-scroll" onClick={() => setOpenFilterColumn(null)}>
        <table>
          <thead>
            <tr>
              {isGroupSelector ? <th className="membership-column">Added</th> : null}
              {COLUMNS.map((column) => (
                <th key={column.key}>
                  <button className="sort-button" onClick={() => toggleSort(column.key)}>
                    <span>{t(column.labelKey)}</span>
                    <span className="sort-indicator">
                      {sortKey === column.key ? (sortDirection === "asc" ? "▲" : "▼") : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
            <tr className="filter-row">
              {isGroupSelector ? <th className="membership-column" aria-label="Group membership" /> : null}
              {COLUMNS.map((column) => (
                <th key={column.key}>
                  <details
                    className="value-filter"
                    onClick={(event) => event.stopPropagation()}
                    onToggle={(event) => {
                      if (event.currentTarget.open) setOpenFilterColumn(column.key);
                      else if (openFilterColumn === column.key) setOpenFilterColumn(null);
                    }}
                    open={openFilterColumn === column.key}
                  >
                    <summary className={isFilterActive(column.key, filters, rangeFilters, numericRanges) ? "is-filtered" : ""}>
                      {t("common.filter")}
                    </summary>
                    <div className="value-filter-menu">
                      {isNumericColumn(column.key) ? (
                        <RangeFilterMenu
                          columnKey={column.key}
                          onChange={(range) => setRangeFilters((current) => ({ ...current, [column.key]: range }))}
                          onReset={() => setRangeFilters((current) => ({ ...current, [column.key]: undefined }))}
                          range={rangeFilters[column.key] ?? numericRanges[column.key]}
                          sourceRange={numericRanges[column.key]}
                        />
                      ) : (
                        <>
                          <div className="value-filter-actions">
                            <TriStateToggle
                              checked={visibleSelectionState(column.key, uniqueValues, filteredUniqueValues, filters) === "all"}
                              indeterminate={visibleSelectionState(column.key, uniqueValues, filteredUniqueValues, filters) === "partial"}
                              label={t("cable.filterAll")}
                              onChange={() => setVisibleColumnFilter(column.key, true)}
                            />
                            <button type="button" onClick={() => setVisibleColumnFilter(column.key, false)}>
                              {t("cable.filterNone")}
                            </button>
                          </div>
                          <input
                            aria-label={`${t("common.filter")} ${t(column.labelKey)}`}
                            className="value-filter-search"
                            onChange={(event) => setFilterText((current) => ({ ...current, [column.key]: event.target.value }))}
                            placeholder={t("common.filter")}
                            type="search"
                            value={filterText[column.key] ?? ""}
                          />
                          <FilterHiddenSummary
                            allValues={uniqueValues[column.key] ?? []}
                            filteredValues={filteredUniqueValues[column.key] ?? []}
                            selectedValues={filters[column.key]}
                          />
                          {(filteredUniqueValues[column.key] ?? []).map((value) => {
                            const selectedValues = filters[column.key] ?? uniqueValues[column.key] ?? [];
                            const isChecked = selectedValues.includes(value);
                            return (
                              <label key={value}>
                                <input
                                  checked={isChecked}
                                  onChange={(event) => setColumnFilter(column.key, value, event.target.checked)}
                                  type="checkbox"
                                />
                                <span>{displayValue(value, column.key, formatCableStatus, formatConstructionPhase, formatPortLabel)}</span>
                              </label>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </details>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pagedCables.map((cable, index) => {
              const groupMembershipCount = groupMemberCounts?.get(cable.uid) ?? 0;
              const membershipState = selectedGroupCount > 0 && groupMembershipCount >= selectedGroupCount ? "all" : groupMembershipCount > 0 ? "some" : "none";
              return (
              <tr
                className={`${membershipState !== "none" ? "is-group-member-cable" : ""} ${membershipState === "some" ? "is-partial-group-member-cable" : ""} ${selectedCableUids.has(cable.uid) ? "is-selected-cable" : ""} ${selectedCableUid === cable.uid ? "is-primary-selected" : ""} change-row-${cable.change_status ?? "green"}`}
                key={`${cable.uid}-${cable.a_port_uid}-${cable.z_port_uid}-${pageStartIndex + index}`}
                onMouseDown={(event) => {
                  if (event.shiftKey || selectionMode !== "single") event.preventDefault();
                }}
                onClick={(event) => handleCableRowClick(cable, event)}
              >
                {isGroupSelector ? (
                  <td className="membership-cell">
                    <button
                      aria-label={membershipState === "all" ? "Remove from selected groups" : "Add to selected groups"}
                      className="membership-toggle"
                      data-cable-editable="true"
                      disabled={!onToggleGroupMembership}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleGroupMembership?.(cable.uid);
                      }}
                      onMouseDown={(event) => event.stopPropagation()}
                      type="button"
                    >
                      <span className={`membership-indicator membership-${membershipState}`}>
                        {membershipState === "all" ? "\u2713" : membershipState === "some" ? <span /> : null}
                      </span>
                    </button>
                  </td>
                ) : null}
                {COLUMNS.map((column) => (
                  <td key={column.key}>
                    {renderCableCell({
                      cable,
                      canEdit,
                      columnKey: column.key,
                      formatCableProgressPhaseName,
                      formatCableProgressStep,
                      formatCableStatus,
                      formatConstructionPhase,
                      formatPortLabel,
                      onCableUpdated,
                      expectedVersion,
                      topologyEnums,
                    })}
                  </td>
                ))}
              </tr>
              );
            })}
          </tbody>
        </table>
        {!visibleCables.length ? <div className="empty-table-space" /> : null}
      </div>
      <PaginationBar
        formatNumber={formatNumber}
        onPageChange={(nextPage) => {
          if (isServerPaged && onPageRequest) onPageRequest((nextPage - 1) * effectivePageSize, effectivePageSize);
          else setPage(nextPage);
        }}
        onPageSizeChange={(nextPageSize) => {
          setPageSize(nextPageSize);
          setPage(1);
          if (isServerPaged && onPageRequest) onPageRequest(0, nextPageSize);
        }}
        page={normalizedPage}
        pageCount={pageCount}
        pageSize={effectivePageSize}
        startIndex={pageStartIndex}
        totalRows={totalRows}
      />
        </>
      ) : null}
    </div>
  );
}

function PaginationBar({
  formatNumber,
  onPageChange,
  onPageSizeChange,
  page,
  pageCount,
  pageSize,
  startIndex,
  totalRows,
}: {
  formatNumber: (value: number) => string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: (typeof PAGE_SIZE_OPTIONS)[number]) => void;
  page: number;
  pageCount: number;
  pageSize: (typeof PAGE_SIZE_OPTIONS)[number];
  startIndex: number;
  totalRows: number;
}) {
  const { t } = useI18n();
  const firstVisible = totalRows ? startIndex + 1 : 0;
  const lastVisible = Math.min(totalRows, startIndex + pageSize);

  return (
    <div className="table-pagination" onClick={(event) => event.stopPropagation()}>
      <div className="table-pagination-range">
        {formatNumber(firstVisible)}-{formatNumber(lastVisible)} / {formatNumber(totalRows)}
      </div>
      <div className="table-pagination-controls">
        <button type="button" onClick={() => onPageChange(1)} disabled={page <= 1}>
          First
        </button>
        <button type="button" onClick={() => onPageChange(Math.max(1, page - 1))} disabled={page <= 1}>
          Prev
        </button>
        <span>
          {formatNumber(page)} / {formatNumber(pageCount)}
        </span>
        <button type="button" onClick={() => onPageChange(Math.min(pageCount, page + 1))} disabled={page >= pageCount}>
          Next
        </button>
        <button type="button" onClick={() => onPageChange(pageCount)} disabled={page >= pageCount}>
          Last
        </button>
        <label>
          <span>{t("common.rows")}</span>
          <select
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value) as (typeof PAGE_SIZE_OPTIONS)[number])}
          >
            {PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {formatNumber(option)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

function ChangeStatusFilter({
  filters,
  onChange,
}: {
  filters: Record<ChangeStatus, boolean>;
  onChange: (status: ChangeStatus, checked: boolean) => void;
}) {
  return (
    <div className="change-status-filter">
      {(["green", "yellow", "cyan", "red", "replaced"] as ChangeStatus[]).map((status) => (
        <label key={status}>
          <input checked={filters[status]} onChange={(event) => onChange(status, event.target.checked)} type="checkbox" />
          <ChangeDot status={status} />
          <span>{changeStatusLabel(status)}</span>
        </label>
      ))}
    </div>
  );
}

function columnValue(cable: CabinetCableDetail, columnKey: CableColumnKey): string {
  if (columnKey === "progress") return phaseSummary(cable.current_phase) || progressSummary(cable.progress);
  if (columnKey === "length_meters") return cable.length_used_meters > 0 ? String(cable.length_used_meters) : "";
  return String(cable[columnKey] ?? "");
}

function numericColumnValue(cable: CabinetCableDetail, columnKey: CableColumnKey): number | null {
  if (columnKey === "length_meters") return cable.length_used_meters > 0 ? cable.length_used_meters : null;
  return null;
}

function isNumericColumn(columnKey: CableColumnKey): boolean {
  return columnKey === "length_meters";
}

function isFilterActive(
  columnKey: CableColumnKey,
  filters: Partial<Record<CableColumnKey, string[]>>,
  rangeFilters: Partial<Record<CableColumnKey, RangeFilter>>,
  numericRanges: Partial<Record<CableColumnKey, NumericRange>>,
): boolean {
  const valueFilter = filters[columnKey];
  if (valueFilter !== undefined) return true;
  const rangeFilter = rangeFilters[columnKey];
  const sourceRange = numericRanges[columnKey];
  if (!rangeFilter || !sourceRange) return false;
  return rangeFilter.min !== sourceRange.min || rangeFilter.max !== sourceRange.max;
}

function displayValue(
  value: string,
  columnKey: CableColumnKey,
  formatCableStatus: (status: string) => string,
  formatConstructionPhase: (phase: string) => string,
  formatPortLabel: (uid: string) => string,
) {
  if (value === "(blank)") return value;
  if (columnKey === "status") return formatCableStatus(value);
  if (columnKey === "construction_phase") return formatConstructionPhase(value);
  if (columnKey === "a_port_uid" || columnKey === "z_port_uid") return formatPortLabel(value);
  return value;
}

function progressSummary(progress: Record<string, string>): string {
  const entries = Object.entries(progress);
  if (!entries.length) return "";
  return entries.map(([step, state]) => `${step}:${state}`).join(", ");
}

function phaseSummary(phase: CableProgressPhase | null): string {
  if (!phase) return "";
  if (Object.keys(phase.task_values ?? {}).length) {
    return `${phase.name}: ${Object.entries(phase.task_values)
      .map(([task, detail]) => `${task} ${detail.value ?? ""}${detail.task_type === "percent" ? "%" : ""}`)
      .join(", ")}`;
  }
  if (phase.phase_type === "parallel_percent") {
    return `${phase.name}: ${Object.entries(phase.tasks)
      .map(([task, value]) => `${task} ${value}%`)
      .join(", ")}`;
  }
  if (phase.phase_type === "enum_state") {
    return `${phase.name}: ${phase.value ?? ""}`;
  }
  return `${phase.name}: ${typeof phase.value === "number" ? phase.value : 0}%`;
}

function renderCableCell({
  cable,
  canEdit,
  columnKey,
  formatCableProgressPhaseName,
  formatCableProgressStep,
  formatCableStatus,
  formatConstructionPhase,
  formatPortLabel,
  onCableUpdated,
  expectedVersion,
  topologyEnums,
}: {
  cable: CabinetCableDetail;
  canEdit: boolean;
  columnKey: CableColumnKey;
  formatCableProgressPhaseName: (phase: string) => string;
  formatCableProgressStep: (step: string) => string;
  formatCableStatus: (status: string) => string;
  formatConstructionPhase: (phase: string) => string;
  formatPortLabel: (uid: string) => string;
  onCableUpdated: (response: OperationResponse) => void;
  expectedVersion: number | null;
  topologyEnums: TopologyEnums | null;
}) {
  if (columnKey === "uid") {
    return (
      <span className="cable-change-cell">
        <ChangeDot status={cable.change_status ?? "green"} />
        <span>{cable.uid}</span>
      </span>
    );
  }
  if (columnKey === "status") {
    if (!canEdit) return formatCableStatus(cable.status);
    return (
      <DeferredSelect
        className="inline-select"
        onCommit={(value) => updateCable(cable.uid, withExpectedVersion({ status: value }, expectedVersion)).then(onCableUpdated)}
        options={(topologyEnums?.cable_import_statuses ?? [cable.status]).map((status) => ({
          label: formatCableStatus(status),
          value: status,
        }))}
        value={cable.status}
      />
    );
  }

  if (columnKey === "construction_phase") {
    return formatConstructionPhase(cable.construction_phase);
  }

  if (columnKey === "length_meters") {
    if (!canEdit) return cable.length_used_meters > 0 ? cable.length_used_meters : "";
    return (
      <DeferredNumberInput
        className="length-input"
        min={0.1}
        onCommit={(value) => updateCable(cable.uid, withExpectedVersion({ length_used_meters: value }, expectedVersion)).then(onCableUpdated)}
        step={0.1}
        value={cable.length_used_meters > 0 ? cable.length_used_meters : ""}
      />
    );
  }

  if (columnKey === "progress") {
    if (!canEdit) return phaseSummary(cable.current_phase) || progressSummary(cable.progress);
    return renderPhaseEditor({
      cable,
      formatCableProgressPhaseName,
      formatCableProgressStep,
      expectedVersion,
      onCableUpdated,
      topologyEnums,
    });
  }

  return displayValue(columnValue(cable, columnKey), columnKey, formatCableStatus, formatConstructionPhase, formatPortLabel);
}

function ChangeDot({ status }: { status: ChangeStatus }) {
  return <span aria-label={changeStatusLabel(status)} className={`change-dot change-dot-${status}`} title={changeStatusLabel(status)} />;
}

function changeStatusLabel(status: ChangeStatus): string {
  if (status === "red") return "Removed";
  if (status === "yellow") return "Changed";
  if (status === "cyan") return "Added";
  if (status === "replaced") return "Replaced";
  return "No change";
}

function renderPhaseEditor({
  cable,
  formatCableProgressPhaseName,
  formatCableProgressStep,
  onCableUpdated,
  expectedVersion,
  topologyEnums,
}: {
  cable: CabinetCableDetail;
  formatCableProgressPhaseName: (phase: string) => string;
  formatCableProgressStep: (step: string) => string;
  expectedVersion: number | null;
  onCableUpdated: (response: OperationResponse) => void;
  topologyEnums: TopologyEnums | null;
}) {
  const phase = cable.current_phase ?? defaultPhase(topologyEnums);
  const phaseDefinitions = topologyEnums?.cable_progress_phases ?? [phaseDefinitionFromPhase(phase)];
  const phaseDefinition = phaseDefinitions.find((definition) => definition.name === phase.name) ?? phaseDefinitions[0];
  const normalizedPhase = normalizePhaseForDefinition(phase, phaseDefinition);
  const primaryTask = phaseDefinition.tasks.find((task) => task.task_type === "percent") ?? phaseDefinition.tasks[0];
  const secondaryTasks = phaseDefinition.tasks.filter((task) => task.name !== primaryTask?.name);

  function save(nextPhase: CableProgressPhase) {
    return updateCable(cable.uid, withExpectedVersion({ current_phase: nextPhase }, expectedVersion)).then(onCableUpdated);
  }

  return (
    <div className="progress-editor">
      <div className="progress-main-row">
        <DeferredSelect
          className="inline-select"
          commitOnChange
          onCommit={(value) => {
            const nextDefinition = phaseDefinitions.find((definition) => definition.name === value);
            if (nextDefinition) return save(defaultPhaseForDefinition(nextDefinition));
          }}
          options={phaseDefinitions.map((definition) => ({
            label: formatPhaseName(definition.name, formatCableProgressPhaseName, formatCableProgressStep),
            value: definition.name,
          }))}
          value={normalizedPhase.name}
        />
        {primaryTask
          ? renderProgressTaskInput({ definition: primaryTask, formatCableProgressStep, normalizedPhase, save })
          : null}
      </div>
      {secondaryTasks.length ? (
        <div className="progress-task-row">
          {secondaryTasks.map((definition) =>
            renderProgressTaskInput({ definition, formatCableProgressStep, normalizedPhase, save }),
          )}
        </div>
      ) : null}
    </div>
  );
}

function defaultPhase(topologyEnums: TopologyEnums | null): CableProgressPhase {
  return defaultPhaseForDefinition(
    topologyEnums?.cable_progress_phases[0] ?? {
      name: "preparation",
      tasks: [
        {
          name: "preparation",
          task_type: "enum",
          enum_values: ["ordered", "received", "labeled", "bundled", "pulled"],
          default_value: "ordered",
        },
      ],
    },
  );
}

function renderProgressTaskInput({
  definition,
  formatCableProgressStep,
  normalizedPhase,
  save,
}: {
  definition: CableProgressPhaseDefinition["tasks"][number];
  formatCableProgressStep: (step: string) => string;
  normalizedPhase: CableProgressPhase;
  save: (nextPhase: CableProgressPhase) => Promise<unknown>;
}) {
  const task = normalizedPhase.task_values[definition.name];
  if (definition.task_type === "enum") {
    return (
      <label className="progress-task" key={definition.name}>
        <span>{formatCableProgressStep(definition.name)}</span>
        <DeferredSelect
          className="inline-select"
          onCommit={(value) =>
            save({
              ...normalizedPhase,
              task_values: {
                ...normalizedPhase.task_values,
                [definition.name]: {
                  task_type: definition.task_type,
                  value,
                  enum_values: definition.enum_values,
                },
              },
            })
          }
          options={definition.enum_values.map((value) => ({
            label: formatCableProgressStep(value),
            value,
          }))}
          value={typeof task?.value === "string" ? task.value : String(definition.default_value ?? definition.enum_values[0] ?? "")}
        />
      </label>
    );
  }
  return (
    <label className="progress-task" key={definition.name}>
      <span>{formatCableProgressStep(definition.name)}</span>
      <DeferredNumberInput
        className="length-input"
        max={100}
        min={0}
        onCommit={(value) =>
          save({
            ...normalizedPhase,
            task_values: {
              ...normalizedPhase.task_values,
              [definition.name]: {
                task_type: definition.task_type,
                value: clampPercent(value),
                enum_values: [],
              },
            },
          })
        }
        step={1}
        value={typeof task?.value === "number" ? task.value : Number(definition.default_value ?? 0)}
      />
    </label>
  );
}

function defaultPhaseForDefinition(definition: CableProgressPhaseDefinition): CableProgressPhase {
  return {
    name: definition.name,
    phase_type: definition.tasks.length > 1 ? "parallel_percent" : definition.tasks[0]?.task_type === "enum" ? "enum_state" : "single_percent",
    value: null,
    tasks: {},
    enum_values: [],
    task_values: Object.fromEntries(
      definition.tasks.map((task) => [
        task.name,
        {
          task_type: task.task_type,
          value: task.default_value,
          enum_values: task.enum_values,
        },
      ]),
    ),
  };
}

function normalizePhaseForDefinition(phase: CableProgressPhase, definition: CableProgressPhaseDefinition): CableProgressPhase {
  const normalized = defaultPhaseForDefinition(definition);
  return {
    ...normalized,
    task_values: Object.fromEntries(
      definition.tasks.map((task) => {
        const existing = phase.task_values?.[task.name];
        if (task.task_type === "enum") {
          const value = typeof existing?.value === "string" && task.enum_values.includes(existing.value) ? existing.value : task.default_value;
          return [task.name, { task_type: task.task_type, value, enum_values: task.enum_values }];
        }
        const value = typeof existing?.value === "number" ? existing.value : Number(task.default_value ?? 0);
        return [task.name, { task_type: task.task_type, value: clampPercent(value), enum_values: [] }];
      }),
    ),
  };
}

function phaseDefinitionFromPhase(phase: CableProgressPhase): CableProgressPhaseDefinition {
  const taskEntries = Object.entries(phase.task_values ?? {});
  return {
    name: phase.name,
    tasks: taskEntries.length
      ? taskEntries.map(([name, task]) => ({
          name,
          task_type: task.task_type,
          enum_values: task.enum_values,
          default_value: task.value,
        }))
      : [
          {
            name: "preparation",
            task_type: "enum",
            enum_values: ["ordered", "received", "labeled", "bundled", "pulled"],
            default_value: "ordered",
          },
        ],
  };
}

function formatPhaseName(
  phaseName: string,
  formatCableProgressPhaseName: (phase: string) => string,
  formatCableProgressStep: (step: string) => string,
): string {
  const formattedPhase = formatCableProgressPhaseName(phaseName);
  if (formattedPhase !== `cable.phaseName.${phaseName}`) return formattedPhase;
  return formatCableProgressStep(phaseName);
}

function clampPercent(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function visibleSelectionState(
  columnKey: CableColumnKey,
  uniqueValues: Partial<Record<CableColumnKey, string[]>>,
  filteredUniqueValues: Partial<Record<CableColumnKey, string[]>>,
  filters: Partial<Record<CableColumnKey, string[]>>,
): "all" | "none" | "partial" {
  const allValues = uniqueValues[columnKey] ?? [];
  const visibleValues = filteredUniqueValues[columnKey] ?? [];
  const selectedValues = filters[columnKey] ?? allValues;
  const visibleSelected = visibleValues.filter((value) => selectedValues.includes(value)).length;
  if (visibleSelected === 0) return "none";
  if (visibleSelected === visibleValues.length) return "all";
  return "partial";
}

function TriStateToggle({
  checked,
  indeterminate,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <label className="tri-state-toggle">
      <input checked={checked} onChange={onChange} ref={ref} type="checkbox" />
      <span>{label}</span>
    </label>
  );
}

function RangeFilterMenu({
  columnKey,
  onChange,
  onReset,
  range,
  sourceRange,
}: {
  columnKey: CableColumnKey;
  onChange: (range: RangeFilter) => void;
  onReset: () => void;
  range: RangeFilter | undefined;
  sourceRange: NumericRange | undefined;
}) {
  const { t } = useI18n();
  if (!sourceRange || !range) {
    return <div className="value-filter-hidden">{t("common.noExamples")}</div>;
  }
  const activeRange = range;
  const span = Math.max(sourceRange.max - sourceRange.min, 1);
  const leftPercent = ((activeRange.min - sourceRange.min) / span) * 100;
  const rightPercent = 100 - ((activeRange.max - sourceRange.min) / span) * 100;

  function updateMin(value: number) {
    onChange({ min: Math.min(value, activeRange.max), max: activeRange.max });
  }

  function updateMax(value: number) {
    onChange({ min: activeRange.min, max: Math.max(value, activeRange.min) });
  }

  return (
    <div className="range-filter">
      <div className="range-filter-labels">
        <span>{sourceRange.min}</span>
        <span>{sourceRange.max}</span>
      </div>
      <div className="range-slider">
        <div className="range-slider-rail">
          <div className="range-slider-track" />
          <div className="range-slider-active" style={{ left: `${leftPercent}%`, right: `${rightPercent}%` }} />
        </div>
        <input
          aria-label={`${columnKey} min`}
          max={sourceRange.max}
          min={sourceRange.min}
          onChange={(event) => updateMin(Number(event.target.value))}
          step={0.1}
          type="range"
          value={activeRange.min}
        />
        <input
          aria-label={`${columnKey} max`}
          max={sourceRange.max}
          min={sourceRange.min}
          onChange={(event) => updateMax(Number(event.target.value))}
          step={0.1}
          type="range"
          value={activeRange.max}
        />
      </div>
      <div className="range-inputs">
        <input
          max={sourceRange.max}
          min={sourceRange.min}
          onChange={(event) => updateMin(Number(event.target.value))}
          step={0.1}
          type="number"
          value={activeRange.min}
        />
        <input
          max={sourceRange.max}
          min={sourceRange.min}
          onChange={(event) => updateMax(Number(event.target.value))}
          step={0.1}
          type="number"
          value={activeRange.max}
        />
      </div>
      <button className="range-reset-button" onClick={onReset} type="button">
        {t("cable.filterAll")}
      </button>
    </div>
  );
}

function CableSelectionSummary({
  cables,
  formatNumber,
}: {
  cables: CabinetCableDetail[];
  formatNumber: (value: number) => string;
}) {
  const typeCounts = countBy(cables, (cable) => cable.cable_type);
  const statusCounts = countBy(cables, (cable) => cable.status);
  const lengthCounts = countBy(cables, (cable) => String(cable.length_meters ?? cable.length_used_meters ?? ""));

  return (
    <div className="selection-summary">
      <span>{formatNumber(typeCounts.length)} types</span>
      <span>{formatNumber(statusCounts.length)} statuses</span>
      <span>{formatNumber(lengthCounts.length)} unique lengths</span>
    </div>
  );
}

function countBy<T>(items: T[], getKey: (item: T) => string): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = getKey(item) || "(blank)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function FilterHiddenSummary({
  allValues,
  filteredValues,
  selectedValues,
}: {
  allValues: string[];
  filteredValues: string[];
  selectedValues: string[] | undefined;
}) {
  const { formatNumber, t } = useI18n();
  const selected = selectedValues ?? allValues;
  const filtered = new Set(filteredValues);
  const hiddenValues = allValues.filter((value) => !filtered.has(value));
  const hiddenSelected = hiddenValues.filter((value) => selected.includes(value)).length;
  const hiddenExcluded = hiddenValues.length - hiddenSelected;
  if (!hiddenValues.length) return null;
  return (
    <div className="value-filter-hidden">
      <span>{t("cable.filterHiddenOn", { count: formatNumber(hiddenSelected) })}</span>
      <span>{t("cable.filterHiddenOff", { count: formatNumber(hiddenExcluded) })}</span>
    </div>
  );
}

function DeferredNumberInput({
  className,
  max,
  min,
  onCommit,
  step,
  value,
}: {
  className?: string;
  max?: number;
  min?: number;
  onCommit: (value: number) => void | Promise<unknown>;
  step?: number;
  value: number | "";
}) {
  const [draft, setDraft] = useState(value === "" ? "" : String(value));
  const [writeFeedback, setWriteFeedback] = useState<"success" | "error" | null>(null);
  const skipNextBlur = useRef(false);
  const original = value === "" ? "" : String(value);

  useEffect(() => {
    setDraft(original);
  }, [original]);

  function commit() {
    if (draft === original) return;
    const nextValue = Number(draft);
    if (!Number.isFinite(nextValue) || (min !== undefined && nextValue < min) || (max !== undefined && nextValue > max)) {
      setDraft(original);
      return;
    }
    handleCommitResult(onCommit(nextValue), setWriteFeedback, () => setDraft(original));
  }

  function revert() {
    setDraft(original);
  }

  return (
    <input
      className={`${className ?? ""} ${feedbackClass(writeFeedback)}`}
      data-cable-editable="true"
      max={max}
      min={min}
      onBlur={() => {
        if (skipNextBlur.current) {
          skipNextBlur.current = false;
          return;
        }
        commit();
      }}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          revert();
          skipNextBlur.current = true;
          event.currentTarget.blur();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
          skipNextBlur.current = true;
          event.currentTarget.blur();
          return;
        }
        if (event.key === "Tab") {
          event.preventDefault();
          commit();
          skipNextBlur.current = true;
          focusAdjacentEditable(event.currentTarget, event.shiftKey);
        }
      }}
      step={step}
      type="number"
      value={draft}
    />
  );
}

function DeferredSelect({
  className,
  commitOnChange = false,
  onCommit,
  options,
  value,
}: {
  className?: string;
  commitOnChange?: boolean;
  onCommit: (value: string) => void | Promise<unknown>;
  options: Array<{ label: string; value: string }>;
  value: string;
}) {
  const [draft, setDraft] = useState(value);
  const [writeFeedback, setWriteFeedback] = useState<"success" | "error" | null>(null);
  const skipNextBlur = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  function commit() {
    if (draft !== value) handleCommitResult(onCommit(draft), setWriteFeedback, () => setDraft(value));
  }

  function commitValue(nextValue: string) {
    if (nextValue !== value) handleCommitResult(onCommit(nextValue), setWriteFeedback, () => setDraft(value));
  }

  function revert() {
    setDraft(value);
  }

  return (
    <select
      className={`${className ?? ""} ${feedbackClass(writeFeedback)}`}
      data-cable-editable="true"
      onBlur={() => {
        if (skipNextBlur.current) {
          skipNextBlur.current = false;
          return;
        }
        commit();
      }}
      onChange={(event) => {
        const nextValue = event.target.value;
        setDraft(nextValue);
        if (commitOnChange) {
          skipNextBlur.current = true;
          commitValue(nextValue);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          revert();
          skipNextBlur.current = true;
          event.currentTarget.blur();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
          skipNextBlur.current = true;
          event.currentTarget.blur();
          return;
        }
        if (event.key === "Tab") {
          event.preventDefault();
          commit();
          skipNextBlur.current = true;
          focusAdjacentEditable(event.currentTarget, event.shiftKey);
        }
      }}
      value={draft}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function handleCommitResult(
  result: void | Promise<unknown>,
  setWriteFeedback: (feedback: "success" | "error" | null) => void,
  onError: () => void,
) {
  if (!result || typeof (result as Promise<unknown>).then !== "function") return;
  (result as Promise<unknown>)
    .then(() => flashLocalWriteFeedback(setWriteFeedback, "success"))
    .catch(() => {
      flashLocalWriteFeedback(setWriteFeedback, "error");
      onError();
    });
}

function flashLocalWriteFeedback(
  setWriteFeedback: (feedback: "success" | "error" | null) => void,
  feedback: "success" | "error",
) {
  setWriteFeedback(feedback);
  window.setTimeout(() => setWriteFeedback(null), 900);
}

function feedbackClass(feedback?: "success" | "error" | null): string {
  if (feedback === "success") return "is-write-success";
  if (feedback === "error") return "is-write-error";
  return "";
}

function withExpectedVersion(payload: UpdateCablePayload, expectedVersion: number | null): UpdateCablePayload {
  return { ...payload, expected_version: expectedVersion ?? undefined };
}

function focusAdjacentEditable(current: HTMLElement, reverse: boolean) {
  const controls = Array.from(document.querySelectorAll<HTMLElement>(".cable-overlay [data-cable-editable='true']"));
  const currentIndex = controls.indexOf(current);
  if (currentIndex < 0) return;
  const nextIndex = reverse ? currentIndex - 1 : currentIndex + 1;
  const next = controls[nextIndex];
  if (next) window.setTimeout(() => next.focus(), 0);
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedValue(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, value]);
  return debouncedValue;
}



function isCableEditTarget(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null;
  return Boolean(element?.closest("[data-cable-editable=\"true\"], button, input, select, textarea, summary, details"));
}
