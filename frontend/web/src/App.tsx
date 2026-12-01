import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { filterCableDetailsByType } from "./components/cableTypeDetails";
import {
  addEntityGroupMembers,
  removeEntityGroupMembers,
  createEntityGroup,
  createEntityGroupFromCableGroup,
  deleteEntityGroup,
  fetchCabinetChangeOrderCables,
  fetchCabinetConnectionSummaries,
  fetchCabinetConnectionCables,
  fetchCabinetDetail,
  fetchCabinetLayout,
  fetchCableSourceGroups,
  fetchChangeOrders,
  fetchCurrentUser,
  fetchEntityGroups,
  fetchEntityGroupCables,
  fetchDataHallCableSummary,
  fetchDataHallCables,
  fetchDeviceConnectionCables,
  fetchDeviceConnections,
  fetchOperations,
  fetchProjectCatalog,
  fetchTopologyEnums,
  updateCabinetStatus,
  updateCable,
  updateDeviceStatus,
  updateEntityGroup,
  type UpdateCablePayload,
  type SaveEntityGroupPayload,
  type UpdateEntityGroupPayload,
} from "./api";
import { cableGroupDefinition, isTrackerWorkGroup } from "./groups/cableGroupFilters";
import { CableDetailOverlay } from "./components/CableDetailOverlay";
import { CabinetConnectionsPanel, type CabinetCableRoute, type DeviceCableRoute } from "./components/CabinetConnectionsPanel";
import { CabinetDetailsPanel } from "./components/CabinetDetailsPanel";
import { CabinetMap } from "./components/CabinetMap";
import { DevicePortLayout } from "./components/DevicePortLayout";
import { EntityGroupsPanel } from "./components/EntityGroupsPanel";
import { EntityGroupSummaryPanel } from "./components/EntityGroupSummaryPanel";
import { ValidationView } from "./components/ValidationView";
import { RoutingPage } from "./routing/RoutingPage";
import type { DataHallBadgeCounts, MapProgressDisplay, MapSize } from "./components/CabinetMap";
import type {
  CableDetailResponse,
  CabinetConnectionSummaryResponse,
  CabinetDetailResponse,
  CabinetCableDetail,
  CabinetCableDetailResponse,
  CabinetLayoutItem,
  ChangeOrderCabinetStats,
  ChangeOrderItemRecord,
  ChangeOrderRecord,
  AuthUser,
  CableGroupSourceRecord,
  DataHallCableBucket,
  DataHallCableSummaryResponse,
  Device,
  DeviceConnectionResponse,
  EntityGroupRecord,
  Operation,
  BulkOperationResponse,
  OperationListResponse,
  OperationResponse,
  ProjectCatalog,
  ProjectMetadata,
  TopologyEnums,
} from "./types";
import { useI18n, type Locale } from "./i18n";
import type { CableProgressRow } from "./progress/CableProgressPage";
import { FdpRackLabels } from "./FdpRackLabels";
import { SelectionProgressDashboard } from "./progress/SelectionProgressDashboard";
import type { CableProgressSelection } from "./progress/progressData";

const FALLBACK_DATA_HALLS = ["DH1", "DH2"];
const WorkforcePage = lazy(() => import("./workforce/WorkforcePage").then(module => ({default: module.WorkforcePage})));
const CableProgressPage = lazy(() => import("./progress/CableProgressPage").then(module => ({ default: module.CableProgressPage })));
const OPERATION_POLL_INTERVAL_MS = 5000;
const SHOW_STANDALONE_ROUTING = false;
type AppMode = "projects" | "topology" | "groups" | "validation" | "operations" | "routing" | "workforce" | "progress";
type ChangeOrderCableStatus = "red" | "yellow" | "cyan" | "replaced";
type CenterViewMode = "cabinet_map" | "port_layout";
type CableDetailPageLoader = (offset: number, limit: number) => Promise<CableDetailResponse>;
export type SelectionMode = "single" | "multi" | "remove";
export type SelectionGesture = {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

export function App() {
  const { locale, setLocale, t } = useI18n();
  const [mode, setMode] = useState<AppMode>("topology");
  const [progressSelection, setProgressSelection] = useState<CableProgressSelection | null>(null);
  const [dataHall, setDataHall] = useState("DH1");
  const [showConceptualRoutes, setShowConceptualRoutes] = useState(false);
  const [routingInspectorHost, setRoutingInspectorHost] = useState<HTMLDivElement | null>(null);
  const [pathwayInspectorHost, setPathwayInspectorHost] = useState<HTMLDivElement | null>(null);
  const [routingInspectorActive, setRoutingInspectorActive] = useState(false);
  const [pathwayInspectorActive, setPathwayInspectorActive] = useState(false);
  // The selected tab owns its side panels even when the route map stays enabled.
  const showRoutingInspector = mode === "topology" && showConceptualRoutes && routingInspectorActive;
  const showPathwayInspector = mode === "topology" && showConceptualRoutes && pathwayInspectorActive;
  const [cabinets, setCabinets] = useState<CabinetLayoutItem[]>([]);
  const [selectedCabinetUid, setSelectedCabinetUid] = useState<string | null>(null);
  const [selectedCabinetUids, setSelectedCabinetUids] = useState<string[]>([]);
  const [detail, setDetail] = useState<CabinetDetailResponse | null>(null);
  const [selectedCabinetDetails, setSelectedCabinetDetails] = useState<CabinetConnectionSummaryResponse[]>([]);
  const [cableDetail, setCableDetail] = useState<CableDetailResponse | null>(null);
  const [selectedCableUid, setSelectedCableUid] = useState<string | null>(null);
  const [selectedCableUids, setSelectedCableUids] = useState<string[]>([]);
  const [isCableDetailLoading, setIsCableDetailLoading] = useState(false);
  const [cableDetailRoute, setCableDetailRoute] = useState<{ source: string; target: string } | null>(null);
  const [cableDetailPageLoader, setCableDetailPageLoader] = useState<CableDetailPageLoader | null>(null);
  const [selectedDeviceUid, setSelectedDeviceUid] = useState<string | null>(null);
  const [selectedDeviceUids, setSelectedDeviceUids] = useState<string[]>([]);
  const [deviceScrollRequest, setDeviceScrollRequest] = useState(0);
  const [deviceDetail, setDeviceDetail] = useState<DeviceConnectionResponse | null>(null);
  const [selectedDeviceDetails, setSelectedDeviceDetails] = useState<DeviceConnectionResponse[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [pendingCabinetDetailCount, setPendingCabinetDetailCount] = useState(0);
  const [mapSize, setMapSize] = useState<MapSize>("medium");
  const [mapProgressDisplay, setMapProgressDisplay] = useState<MapProgressDisplay>("text");
  const [centerViewMode, setCenterViewMode] = useState<CenterViewMode>("cabinet_map");
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("single");
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [projectCatalog, setProjectCatalog] = useState<ProjectCatalog | null>(null);
  const [selectedProjectUid, setSelectedProjectUid] = useState<string | null>(null);
  const [topologyEnums, setTopologyEnums] = useState<TopologyEnums | null>(null);
  const [dataHallCableSummary, setDataHallCableSummary] = useState<DataHallCableSummaryResponse | null>(null);
  const [operationList, setOperationList] = useState<OperationListResponse | null>(null);
  const [changeOrders, setChangeOrders] = useState<ChangeOrderRecord[]>([]);
  const [entityGroups, setEntityGroups] = useState<EntityGroupRecord[]>([]);
  const [cableSourceGroups, setCableSourceGroups] = useState<CableGroupSourceRecord[]>([]);
  const [activeEntityGroupUid, setActiveEntityGroupUid] = useState<string | null>(null);
  const [selectedEntityGroupUids, setSelectedEntityGroupUids] = useState<string[]>([]);
  const [groupCableDetails, setGroupCableDetails] = useState<CableDetailResponse[]>([]);
  const [isGroupCableDetailLoading, setIsGroupCableDetailLoading] = useState(false);
  const [groupActionMessage, setGroupActionMessage] = useState<string | null>(null);
  const [isEntityGroupDataLoading, setIsEntityGroupDataLoading] = useState(true);
  const [removingEntityGroupUids, setRemovingEntityGroupUids] = useState<string[]>([]);
  const [isCreatingFromCableGroup, setIsCreatingFromCableGroup] = useState(false);
  const [isCreatingMissingCableGroups, setIsCreatingMissingCableGroups] = useState(false);
  const [sourceUpdateOperations, setSourceUpdateOperations] = useState<Operation[]>([]);
  const [fdpCabinets, setFdpCabinets] = useState<CabinetLayoutItem[]>([]);
  const [selectedChangeOrderNumbers, setSelectedChangeOrderNumbers] = useState<number[]>([]);
  const [pendingSaveCount, setPendingSaveCount] = useState(0);
  const [lastSavedVersion, setLastSavedVersion] = useState<number | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [operationCursorVersion, setOperationCursorVersion] = useState<number | null>(null);
  const [undoStack, setUndoStack] = useState<Operation[]>([]);
  const [redoStack, setRedoStack] = useState<Operation[]>([]);
  const cabinetLayoutCacheRef = useRef<Record<string, CabinetLayoutItem[]>>({});
  const cabinetDetailCacheRef = useRef<Record<string, CabinetDetailResponse>>({});
  const cabinetDetailRequestCacheRef = useRef<Partial<Record<string, Promise<CabinetDetailResponse>>>>({});
  const cabinetConnectionSummaryCacheRef = useRef<Record<string, CabinetConnectionSummaryResponse>>({});
  const cabinetConnectionSummaryRequestCacheRef = useRef<
    Partial<Record<string, Promise<CabinetConnectionSummaryResponse>>>
  >({});
  const dataHallCableSummaryCacheRef = useRef<Record<string, DataHallCableSummaryResponse>>({});
  const deviceDetailCacheRef = useRef<Record<string, DeviceConnectionResponse>>({});
  const cableDetailRequestRef = useRef(0);
  const lastSeenOperationIdRef = useRef<number | null>(null);
  const isPollingOperationsRef = useRef(false);
  const pollOperationsRef = useRef<() => void>(() => {});
  pollOperationsRef.current = pollOperations;
  const topologyProgressRefreshRef = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const canEdit = currentUser?.role === "manager" || currentUser?.role === "editor";
  const canManageGroups = currentUser?.role === "manager";
  const selectedProject = useMemo(
    () => projectCatalog?.projects.find((project) => project.uid === selectedProjectUid) ?? projectCatalog?.projects[0] ?? null,
    [projectCatalog, selectedProjectUid],
  );
  const dataHalls = selectedProject?.data_halls.length ? selectedProject.data_halls : FALLBACK_DATA_HALLS;
  const isProjectTopologyAvailable = !selectedProject || selectedProject.status === "active";
  // Do not issue topology requests using the generic fallback hall before the project catalog resolves.
  const isProjectTopologyReady = Boolean(
    selectedProjectUid && selectedProject && dataHalls.includes(dataHall),
  );
  const fdpRackLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const cabinet of [...fdpCabinets, ...cabinets]) {
      if (cabinet.category !== "FDP" || !cabinet.rack_tag) continue;
      const position = cabinet.fdp_nearest_rack_id ?? cabinet.cabinet_id;
      labels.set(cabinet.cabinet_uid, `${cabinet.rack_tag} (${cabinet.data_hall_id}:${position})`);
    }
    return labels;
  }, [fdpCabinets, cabinets]);

  useEffect(() => {
    setProgressSelection(null);
  }, [selectedProjectUid, dataHall, mode, selectedCabinetUids, showConceptualRoutes]);

  useEffect(() => {
    if (!selectedProjectUid || !isProjectTopologyAvailable) return;
    const controller = new AbortController();
    fetchCabinetLayout(undefined, controller.signal, "FDP")
      .then((racks) => {
        if (!controller.signal.aborted) setFdpCabinets(racks);
      })
      .catch(() => {
        // The current hall's layout can still supply local FDP labels.
      });
    return () => controller.abort();
  }, [selectedProjectUid, isProjectTopologyAvailable]);

  useEffect(() => {
    fetchCurrentUser()
      .then(setCurrentUser)
      .catch((requestError: Error) => setError(requestError.message));
    fetchProjectCatalog()
      .then((catalog) => {
        setProjectCatalog(catalog);
        setSelectedProjectUid(catalog.default_project_uid);
      })
      .catch((requestError: Error) => setError(requestError.message));
    fetchTopologyEnums()
      .then(setTopologyEnums)
      .catch((requestError: Error) => setError(requestError.message));
  }, []);

  useEffect(() => {
    if (!dataHalls.includes(dataHall)) {
      setDataHall(dataHalls[0] ?? FALLBACK_DATA_HALLS[0]);
      clearSelection();
    }
  }, [dataHall, dataHalls]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (mode === "routing") return;
      const target = event.target as HTMLElement | null;
      const isEditable =
        target?.tagName === "INPUT" || target?.tagName === "SELECT" || target?.tagName === "TEXTAREA";
      if (isEditable || !(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        runClientUndo();
      }
      if (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)) {
        event.preventDefault();
        runClientRedo();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  useEffect(() => {
    if (!isProjectTopologyAvailable) {
      setCabinets([]);
      setIsLoading(false);
      setDataHallCableSummary(null);
      return;
    }
    if (!isProjectTopologyReady) return;

    const cachedLayout = cabinetLayoutCacheRef.current[dataHall];
    if (cachedLayout) {
      setCabinets(cachedLayout);
      setIsLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setCabinets([]);
    setError(null);
    fetchCabinetLayout(dataHall)
      .then((layout) => {
        if (cancelled) return;
        cabinetLayoutCacheRef.current[dataHall] = layout;
        setCabinets(layout);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setError(requestError.message);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dataHall, isProjectTopologyAvailable, isProjectTopologyReady, selectedProjectUid]);

  useEffect(() => {
    if (!isProjectTopologyAvailable) {
      setDataHallCableSummary(null);
      return;
    }
    if (!isProjectTopologyReady) return;

    const cachedSummary = dataHallCableSummaryCacheRef.current[dataHall];
    if (cachedSummary) {
      setDataHallCableSummary(cachedSummary);
      return;
    }

    let cancelled = false;
    setDataHallCableSummary(null);
    fetchDataHallCableSummary(dataHall)
      .then((summary) => {
        if (cancelled) return;
        dataHallCableSummaryCacheRef.current[dataHall] = summary;
        setDataHallCableSummary(summary);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setError(requestError.message);
      });
    return () => {
      cancelled = true;
    };
  }, [dataHall, isProjectTopologyAvailable, isProjectTopologyReady, selectedProjectUid]);

  useEffect(() => {
    if (!selectedCabinetUid || selectedCabinetUids.length > 1) return;
    setError(null);
    loadCabinetDetail(selectedCabinetUid)
      .then(setDetail)
      .catch((requestError: Error) => setError(requestError.message));
  }, [selectedCabinetUid, selectedCabinetUids.length]);

  useEffect(() => {
    let cancelled = false;
    if (selectedCabinetUids.length <= 1) {
      setSelectedCabinetDetails([]);
      return;
    }

    setSelectedCabinetDetails(
      selectedCabinetUids
        .map((cabinetUid) => cabinetConnectionSummaryCacheRef.current[cabinetUid])
        .filter((summary): summary is CabinetConnectionSummaryResponse => Boolean(summary)),
    );
    setError(null);
    loadCabinetConnectionSummaries(selectedCabinetUids)
      .then((details) => {
        if (!cancelled) setSelectedCabinetDetails(details);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setError(requestError.message);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCabinetUids]);

  useEffect(() => {
    let cancelled = false;
    if (selectedDeviceUids.length <= 1) {
      setSelectedDeviceDetails([]);
      return;
    }

    setError(null);
    Promise.all(selectedDeviceUids.map(loadDeviceConnections))
      .then((details) => {
        if (!cancelled) setSelectedDeviceDetails(details);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setError(requestError.message);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDeviceUids]);

  useEffect(() => {
    if (!currentUser || !selectedProject?.uid) {
      setIsEntityGroupDataLoading(true);
      return;
    }
    let cancelled = false;
    setIsEntityGroupDataLoading(true);
    setActiveEntityGroupUid(null); setSelectedEntityGroupUids([]); setEntityGroups([]);
    Promise.allSettled([fetchCableSourceGroups(selectedProject.uid), fetchEntityGroups("cable", selectedProject.uid)])
      .then(([sourceGroupsResult, groupsResult]) => {
        if (cancelled) return;
        if (sourceGroupsResult.status === "fulfilled") {
          setCableSourceGroups(sourceGroupsResult.value);
        } else {
          setCableSourceGroups([]);
        }
        if (groupsResult.status === "fulfilled") {
          const groups = groupsResult.value;
          setEntityGroups(groups);
          const firstGroupUid = groups[0]?.uid ?? null;
          setActiveEntityGroupUid((current) => current ?? firstGroupUid);
          setSelectedEntityGroupUids((current) => {
            const valid = current.filter((uid) => groups.some((group) => group.uid === uid));
            return valid.length ? valid : firstGroupUid ? [firstGroupUid] : [];
          });
        } else {
          setError(groupsResult.reason instanceof Error ? groupsResult.reason.message : "Failed to load entity groups");
        }
      })
      .finally(() => {
        if (!cancelled) setIsEntityGroupDataLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser, selectedProject?.uid]);

  useEffect(() => {
    if (!currentUser || !selectedProject?.uid || !entityGroups.some(group => cableGroupDefinition(group)?.auto_update)) return;
    const controller = new AbortController();
    const projectUid = selectedProject.uid;
    const timer = setInterval(() => {
      fetchEntityGroups("cable", projectUid).then(groups => {
        if (!controller.signal.aborted) setEntityGroups(groups);
      }).catch(() => { /* Keep the current groups visible until the next refresh. */ });
    }, 30_000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [currentUser, selectedProject?.uid, entityGroups.some(group => cableGroupDefinition(group)?.auto_update)]);

  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    fetchChangeOrders()
      .then((orders) => {
        if (!cancelled) setChangeOrders(orders);
      })
      .catch(() => {
        if (!cancelled) setChangeOrders([]);
      });
    fetchAllSourceUpdateOperations()
      .then((operations) => {
        if (!cancelled) setSourceUpdateOperations(operations);
      })
      .catch(() => {
        if (!cancelled) setSourceUpdateOperations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  useEffect(() => {
    if (mode !== "groups" || selectedEntityGroupUids.length === 0) {
      setGroupCableDetails([]);
      setIsGroupCableDetailLoading(false);
      return;
    }
    let cancelled = false;
    setIsGroupCableDetailLoading(true);
    const manualGroupUids = selectedEntityGroupUids.filter((uid) => {
      const group = entityGroups.find((candidate) => candidate.uid === uid);
      return group && !isTrackerWorkGroup(group);
    });
    Promise.all(manualGroupUids.map((uid) => fetchEntityGroupCables(uid)))
      .then((details) => {
        if (!cancelled) setGroupCableDetails(details);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setError(requestError.message);
      })
      .finally(() => {
        if (!cancelled) setIsGroupCableDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, selectedEntityGroupUids, entityGroups]);

  useEffect(() => {
    if (mode !== "operations") return;
    refreshOperations();
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    let intervalId: number | null = null;

    fetchOperations(1)
      .then((operations) => {
        if (cancelled) return;
        updateOperationCursor(operations.version);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setError(requestError.message);
      });

    intervalId = window.setInterval(() => {
      pollOperationsRef.current();
    }, OPERATION_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (intervalId != null) window.clearInterval(intervalId);
    };
  }, []);

  useEffect(() => {
    if (topologyProgressRefreshRef.current && ["topology", "groups", "routing"].includes(mode)) {
      topologyProgressRefreshRef.current = false;
      refreshTopologyContext();
    }
  }, [mode]);

  const selectedCabinetDetailRows = useMemo(() => {
    const byUid = new Map<string, CabinetConnectionSummaryResponse>();
    if (detail) {
      byUid.set(detail.cabinet.cabinet_uid, {
        cabinet_uid: detail.cabinet.cabinet_uid,
        intra_cabinet_connection: detail.intra_cabinet_connection,
        connections: detail.connections,
      });
    }
    for (const selectedDetail of selectedCabinetDetails) {
      byUid.set(selectedDetail.cabinet_uid, selectedDetail);
    }
    return [...byUid.values()];
  }, [detail, selectedCabinetDetails]);
  const selectedCabinetUidSet = useMemo(() => new Set(selectedCabinetUids), [selectedCabinetUids]);
  const selectedDeviceUidSet = useMemo(() => new Set(selectedDeviceUids), [selectedDeviceUids]);
  const selectedCableUidSet = useMemo(() => new Set(selectedCableUids), [selectedCableUids]);
  const selectedChangeOrderNumberSet = useMemo(() => new Set(selectedChangeOrderNumbers), [selectedChangeOrderNumbers]);
  const activeEntityGroup = useMemo(
    () => entityGroups.find((group) => group.uid === activeEntityGroupUid) ?? null,
    [activeEntityGroupUid, entityGroups],
  );
  const activeGroupCableMemberUidSet = useMemo(
    () => new Set(activeEntityGroup?.members.filter((member) => member.entity_type === "cable").map((member) => member.entity_uid) ?? []),
    [activeEntityGroup],
  );
  const selectedEntityGroups = useMemo(
    () => selectedEntityGroupUids.map((uid) => entityGroups.find((group) => group.uid === uid)).filter((group): group is EntityGroupRecord => Boolean(group)),
    [entityGroups, selectedEntityGroupUids],
  );
  const canEditSelectedGroups = mode === "groups" && canManageGroups && selectedEntityGroups.length > 0 &&
    selectedEntityGroups.every((group) => !isTrackerWorkGroup(group));
  const selectedGroupCableMemberCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of selectedEntityGroups) {
      for (const member of group.members) {
        if (member.entity_type !== "cable") continue;
        counts.set(member.entity_uid, (counts.get(member.entity_uid) ?? 0) + 1);
      }
    }
    return counts;
  }, [selectedEntityGroups]);
  const groupSelectedCabinetUidSet = useMemo(
    () => new Set(selectedEntityGroups.flatMap((group) => group.associated_cabinet_uids)),
    [selectedEntityGroups],
  );
  const groupAddedCabinetUidSet = useMemo(() => {
    if (mode !== "groups" || selectionMode === "remove") return new Set<string>();
    return new Set([...selectedCabinetUidSet].filter((uid) => !groupSelectedCabinetUidSet.has(uid)));
  }, [groupSelectedCabinetUidSet, mode, selectedCabinetUidSet, selectionMode]);
  const groupRemovedCabinetUidSet = useMemo(() => {
    if (mode !== "groups" || selectionMode !== "remove") return new Set<string>();
    return new Set([...selectedCabinetUidSet].filter((uid) => groupSelectedCabinetUidSet.has(uid)));
  }, [groupSelectedCabinetUidSet, mode, selectedCabinetUidSet, selectionMode]);
  const groupActiveConnectionCounts = useMemo(
    () => buildGroupCabinetNeighborCounts(groupCableDetails, groupSelectedCabinetUidSet),
    [groupCableDetails, groupSelectedCabinetUidSet],
  );
  const groupRemainingConnectionCounts = useMemo(() => {
    if (groupRemovedCabinetUidSet.size === 0) return groupActiveConnectionCounts;
    const remaining = new Set([...groupSelectedCabinetUidSet].filter((uid) => !groupRemovedCabinetUidSet.has(uid)));
    return buildGroupCabinetNeighborCounts(groupCableDetails, remaining);
  }, [groupActiveConnectionCounts, groupCableDetails, groupRemovedCabinetUidSet, groupSelectedCabinetUidSet]);
  const groupLostNeighborUids = useMemo(() => {
    const lost = new Set<string>();
    for (const [cabinetUid, count] of groupActiveConnectionCounts) {
      if (count > 0 && (groupRemainingConnectionCounts.get(cabinetUid) ?? 0) === 0) lost.add(cabinetUid);
    }
    return lost;
  }, [groupActiveConnectionCounts, groupRemainingConnectionCounts]);
  const groupReducedConnectionCounts = useMemo(() => {
    const reduced = new Map<string, number>();
    for (const [cabinetUid, count] of groupActiveConnectionCounts) {
      const remaining = groupRemainingConnectionCounts.get(cabinetUid) ?? 0;
      if (remaining > 0 && remaining < count) reduced.set(cabinetUid, remaining);
    }
    return reduced;
  }, [groupActiveConnectionCounts, groupRemainingConnectionCounts]);
  const groupAddedConnectionCounts = useMemo(
    () => buildDetailNeighborCounts(selectedCabinetDetailRows, groupAddedCabinetUidSet),
    [groupAddedCabinetUidSet, selectedCabinetDetailRows],
  );
  const normalCabinetConnectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (deviceDetail) {
      for (const cabinetUid of deviceDetail.connected_cabinet_uids) counts.set(cabinetUid, 1);
      return counts;
    }
    for (const selectedDetail of selectedCabinetDetailRows) {
      if (!selectedCabinetUidSet.has(selectedDetail.cabinet_uid)) continue;
      for (const connection of selectedDetail.connections) {
        counts.set(connection.target_cabinet_uid, (counts.get(connection.target_cabinet_uid) ?? 0) + 1);
      }
    }
    return counts;
  }, [deviceDetail, selectedCabinetDetailRows, selectedCabinetUidSet]);
  const cabinetConnectionCounts = mode === "groups" ? groupActiveConnectionCounts : normalCabinetConnectionCounts;
  const connectedCabinetUids = useMemo(() => {
    if (mode === "groups") {
      return new Set([
        ...groupActiveConnectionCounts.keys(),
        ...groupAddedConnectionCounts.keys(),
        ...groupLostNeighborUids,
        ...groupReducedConnectionCounts.keys(),
      ]);
    }
    return new Set(normalCabinetConnectionCounts.keys());
  }, [groupActiveConnectionCounts, groupAddedConnectionCounts, groupLostNeighborUids, groupReducedConnectionCounts, mode, normalCabinetConnectionCounts]);
  const mapSelectedCabinetUidSet = mode === "groups" ? groupSelectedCabinetUidSet : selectedCabinetUidSet;
  const mapSelectedCabinetUid = selectedCabinetUid;
  const connectedDataHallCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const cabinetUid of connectedCabinetUids) {
      const hall = cabinetUid.split(":")[0];
      counts.set(hall, (counts.get(hall) ?? 0) + 1);
    }
    return counts;
  }, [connectedCabinetUids]);
  const groupDataHallBadges = useMemo(() => {
    if (mode !== "groups") return undefined;
    const badges = new Map<string, DataHallBadgeCounts>();
    addDataHallBadgeCounts(badges, groupSelectedCabinetUidSet, "count");
    addDataHallBadgeCounts(badges, groupAddedCabinetUidSet, "added");
    addDataHallBadgeCounts(badges, groupRemovedCabinetUidSet, "removed");
    return badges;
  }, [groupAddedCabinetUidSet, groupRemovedCabinetUidSet, groupSelectedCabinetUidSet, mode]);
  const connectedDeviceUids = useMemo(
    () => new Set(deviceDetail?.connected_devices.map((connection) => connection.target_device_uid) ?? []),
    [deviceDetail],
  );
  const changeOrderOptions = useMemo(
    () => buildChangeOrderOptions(changeOrders, sourceUpdateOperations),
    [changeOrders, sourceUpdateOperations],
  );
  const changeOrderStatsByCabinet = useMemo(
    () => buildChangeOrderCabinetStats(changeOrders, sourceUpdateOperations, selectedChangeOrderNumbers),
    [changeOrders, sourceUpdateOperations, selectedChangeOrderNumbers],
  );
  const selectedDevice = useMemo(() => {
    if (!selectedDeviceUid) return null;
    return detail?.devices.find((device) => `${device.cabinet_id}:${device.rack_unit}` === selectedDeviceUid) ?? null;
  }, [detail, selectedDeviceUid]);
  const selectedCable = useMemo(
    () => cableDetail?.cables.find((cable) => cable.uid === selectedCableUid) ?? null,
    [cableDetail, selectedCableUid],
  );

  function clearSelection() {
    setSelectedCabinetUid(null);
    setSelectedCabinetUids([]);
    setDetail(null);
    setSelectedCabinetDetails([]);
    closeCableDetail();
    setCenterViewMode("cabinet_map");
    clearDeviceSelection();
  }

  function loadCabinetDetail(cabinetUid: string, options: { showLoading?: boolean } = {}): Promise<CabinetDetailResponse> {
    const cachedDetail = cabinetDetailCacheRef.current[cabinetUid];
    if (cachedDetail) return Promise.resolve(cachedDetail);
    const showLoading = options.showLoading ?? true;
    const pendingRequest = cabinetDetailRequestCacheRef.current[cabinetUid];
    if (pendingRequest) return showLoading ? trackCabinetDetailLoading(pendingRequest) : pendingRequest;

    const request = fetchCabinetDetail(cabinetUid)
      .then((nextDetail) => {
        cabinetDetailCacheRef.current[cabinetUid] = nextDetail;
        return nextDetail;
      })
      .finally(() => {
        delete cabinetDetailRequestCacheRef.current[cabinetUid];
      });
    cabinetDetailRequestCacheRef.current[cabinetUid] = request;
    return showLoading ? trackCabinetDetailLoading(request) : request;
  }

  function loadCabinetConnectionSummaries(cabinetUids: string[]): Promise<CabinetConnectionSummaryResponse[]> {
    const normalizedUids = [...new Set(cabinetUids)];
    const missingUids = normalizedUids.filter(
      (cabinetUid) =>
        !cabinetConnectionSummaryCacheRef.current[cabinetUid]
        && !cabinetConnectionSummaryRequestCacheRef.current[cabinetUid],
    );
    if (missingUids.length > 0) {
      const batchRequest = fetchCabinetConnectionSummaries(missingUids);
      for (const cabinetUid of missingUids) {
        const request = batchRequest
          .then((summaries) => {
            for (const summary of summaries) {
              cabinetConnectionSummaryCacheRef.current[summary.cabinet_uid] = summary;
            }
            const summary = cabinetConnectionSummaryCacheRef.current[cabinetUid];
            if (!summary) throw new Error(`Cabinet connection summary was not returned for ${cabinetUid}`);
            return summary;
          })
          .finally(() => {
            delete cabinetConnectionSummaryRequestCacheRef.current[cabinetUid];
          });
        cabinetConnectionSummaryRequestCacheRef.current[cabinetUid] = request;
      }
    }

    return trackCabinetDetailLoading(
      Promise.all(
        normalizedUids.map((cabinetUid) => {
          const cached = cabinetConnectionSummaryCacheRef.current[cabinetUid];
          if (cached) return Promise.resolve(cached);
          const pending = cabinetConnectionSummaryRequestCacheRef.current[cabinetUid];
          if (pending) return pending;
          return Promise.reject(new Error(`Cabinet connection summary request was not started for ${cabinetUid}`));
        }),
      ),
    );
  }

  function trackCabinetDetailLoading<T>(request: Promise<T>): Promise<T> {
    setPendingCabinetDetailCount((count) => count + 1);
    return request.finally(() => {
      setPendingCabinetDetailCount((count) => Math.max(0, count - 1));
    });
  }

  function loadDeviceConnections(deviceUid: string): Promise<DeviceConnectionResponse> {
    const cachedDetail = deviceDetailCacheRef.current[deviceUid];
    if (cachedDetail) return Promise.resolve(cachedDetail);
    const parsed = parseDeviceUid(deviceUid);
    if (!parsed) return Promise.reject(new Error(`Invalid device uid: ${deviceUid}`));
    return fetchDeviceConnections(parsed.cabinetUid, parsed.rackUnit).then((nextDetail) => {
      deviceDetailCacheRef.current[deviceUid] = nextDetail;
      return nextDetail;
    });
  }

  function clearDeviceSelection() {
    setSelectedDeviceUid(null);
    setSelectedDeviceUids([]);
    setDeviceDetail(null);
    setSelectedDeviceDetails([]);
    setCenterViewMode("cabinet_map");
  }

  function viewConnectionCables(routes: CabinetCableRoute[], cableType?: string) {
    if (!routes.length) return;
    const sourceLabel = routes.length === 1 ? routes[0].sourceCabinetUid : `${routes.length} cabinet routes`;
    const targetUids = [...new Set(routes.map((route) => route.targetCabinetUid))];
    const targetLabel = targetUids.length === 1 ? targetUids[0] : `${targetUids.length} peer cabinets`;
    openCableDetail(
      { source: fdpRackLabels.get(sourceLabel) ?? sourceLabel, target: (fdpRackLabels.get(targetLabel) ?? targetLabel) + (cableType === undefined ? "" : ` · ${cableType}`) },
      () =>
        Promise.all(
          routes.map((route) => fetchCabinetConnectionCables(route.sourceCabinetUid, route.targetCabinetUid)),
        ).then((responses) => filterCableDetailsByType(mergeCabinetCableDetails(sourceLabel, targetLabel, responses), cableType)),
    );
  }

  function openSelectionProgress(selection: CableProgressSelection) {
    closeCableDetail();
    setProgressSelection(selection);
  }

  function handleProgressSaved(version: number) {
    updateOperationCursor(version);
    setLastSavedVersion(current => Math.max(current ?? 0, version));
    setLastSavedAt(new Date().toLocaleTimeString());
    refreshTopologyContext();
  }

  function viewProgressCables(row: CableProgressRow) {
    openCableDetail({
      source: fdpRackLabels.get(row.switch_uid) ?? row.switch_uid,
      target: fdpRackLabels.get(row.peer_uid) ?? row.peer_tag ?? row.peer_uid,
    }, async () => {
      const response = await fetchCabinetConnectionCables(row.switch_uid, row.peer_uid);
      const cables = response.cables.filter((cable) => {
        if (cable.cable_type !== row.cable_type || cable.construction_phase !== row.construction_phase ||
            ["red", "replaced"].includes(cable.change_status ?? "")) return false;
        if (!row.fdp_face) return true;
        const prefix = `${row.peer_uid}:`;
        const panelPort = [cable.a_port_uid, cable.z_port_uid].find((uid) => uid.startsWith(prefix));
        return panelPort?.match(/-[1-3]([bw])-/i)?.[1].toUpperCase() === row.fdp_face;
      });
      return { ...response, cables };
    });
  }

  function viewCabinetChangeOrderCables(cabinetUid: string, changeStatus: ChangeOrderCableStatus) {
    const statusLabel = changeStatus === "red" ? "Removed" : changeStatus === "yellow" ? "Changed" : changeStatus === "cyan" ? "Added" : "Replaced";
    const selectedChangeOrderKeys = changeOrderOptions
      .filter((option) => selectedChangeOrderNumberSet.has(option.number))
      .map((option) => option.key);
    const selectedLabel = selectedChangeOrderKeys.length ? ` (${selectedChangeOrderKeys.length} COs)` : "";
    openCableDetail(
      { source: fdpRackLabels.get(cabinetUid) ?? cabinetUid, target: `${statusLabel} change order cables${selectedLabel}` },
      () => fetchCabinetChangeOrderCables(cabinetUid, changeStatus, selectedChangeOrderKeys),
    );
  }

  function viewDeviceConnectionCables(routes: DeviceCableRoute[], cableType?: string) {
    if (!routes.length) return;
    const sourceLabel = routes.length === 1 ? routes[0].sourceDeviceUid : `${routes.length} device routes`;
    const targetUids = [...new Set(routes.map((route) => route.targetDeviceUid))];
    const targetLabel = targetUids.length === 1 ? targetUids[0] : `${targetUids.length} peer devices`;
    openCableDetail(
      { source: sourceLabel, target: targetLabel + (cableType === undefined ? "" : ` · ${cableType}`) },
      () =>
        Promise.all(routes.map((route) => fetchDeviceConnectionCables(route.sourceDeviceUid, route.targetDeviceUid))).then(
          (responses) => filterCableDetailsByType(mergeDeviceCableDetails(sourceLabel, targetLabel, responses), cableType),
        ),
    );
  }

  function viewDataHallCables(bucket: DataHallCableBucket, cableType: string) {
    const target = bucket.scope === "internal" ? `${dataHall} ${cableType}` : `${bucket.target_data_hall ?? "External"} ${cableType}`;
    const loadPage: CableDetailPageLoader = (offset, limit) =>
      fetchDataHallCables(dataHall, bucket.scope, cableType, bucket.target_data_hall, limit, offset);
    openCableDetail(
      { source: dataHall, target },
      () => loadPage(0, 25),
      loadPage,
    );
  }

  function refreshEntityGroups(nextActiveUid?: string | null) {
    fetchCableSourceGroups(selectedProject?.uid)
      .then(setCableSourceGroups)
      .catch(() => setCableSourceGroups([]));
    fetchEntityGroups("cable", selectedProject?.uid)
      .then((groups) => {
        setEntityGroups(groups);
        if (nextActiveUid !== undefined) {
          setActiveEntityGroupUid(nextActiveUid);
          setSelectedEntityGroupUids(nextActiveUid ? [nextActiveUid] : []);
          return;
        }
        setSelectedEntityGroupUids((current) => {
          const valid = current.filter((uid) => groups.some((group) => group.uid === uid));
          const next = valid.length ? valid : groups[0]?.uid ? [groups[0].uid] : [];
          setActiveEntityGroupUid((currentActive) => currentActive && next.includes(currentActive) ? currentActive : next.at(-1) ?? null);
          return next;
        });
      })
      .catch((requestError: Error) => setError(requestError.message));
  }

  function showCreatedGroupsImmediately(groups: EntityGroupRecord[]) {
    if (!groups.length) return;
    const createdUids = new Set(groups.map((group) => group.uid));
    setEntityGroups((current) => [...current.filter((group) => !createdUids.has(group.uid)), ...groups].sort((left, right) => left.name.localeCompare(right.name)));
    const activeUid = groups.at(-1)?.uid ?? null;
    setActiveEntityGroupUid(activeUid);
    setSelectedEntityGroupUids(activeUid ? [activeUid] : []);
  }

  async function createCableGroup(payload: SaveEntityGroupPayload) {
    if (!canManageGroups || isCreatingFromCableGroup || isCreatingMissingCableGroups) throw new Error("Group editing is currently unavailable.");
    setError(null);
    const group = await createEntityGroup({...payload, project_uid: selectedProject?.uid, entity_type: "cable"});
    showCreatedGroupsImmediately([group]);
    refreshEntityGroups(group.uid);
  }

  function createCableGroupFromSourceGroup(sourceGroup: string) {
    if (!canManageGroups || isCreatingFromCableGroup || isCreatingMissingCableGroups) return;
    setError(null);
    setGroupActionMessage(null);
    setIsCreatingFromCableGroup(true);
    createEntityGroupFromCableGroup(sourceGroup, selectedProject?.uid)
      .then((group) => {
        showCreatedGroupsImmediately([group]);
        setGroupActionMessage(`Created ${group.name} with ${group.member_count} cables from GROUP ${sourceGroup}.`);
        refreshEntityGroups(group.uid);
      })
      .catch((requestError: Error) => setError(requestError.message))
      .finally(() => setIsCreatingFromCableGroup(false));
  }

  function createCableGroupsFromSourceGroups(sourceGroups: string[]) {
    if (!canManageGroups || sourceGroups.length === 0 || isCreatingFromCableGroup || isCreatingMissingCableGroups) return;
    setError(null);
    setGroupActionMessage(null);
    setIsCreatingMissingCableGroups(true);
    Promise.all(sourceGroups.map(source => createEntityGroupFromCableGroup(source, selectedProject?.uid)))
      .then((groups) => {
        showCreatedGroupsImmediately(groups);
        const cableCount = groups.reduce((total, group) => total + group.member_count, 0);
        setGroupActionMessage(`Created ${groups.length} groups with ${cableCount} total cable memberships.`);
        refreshEntityGroups(groups.at(-1)?.uid ?? null);
      })
      .catch((requestError: Error) => setError(requestError.message))
      .finally(() => setIsCreatingMissingCableGroups(false));
  }

  async function updateCableGroup(groupUid: string, payload: UpdateEntityGroupPayload) {
    if (!canManageGroups) throw new Error("Group editing is currently unavailable.");
    setError(null);
    const group = await updateEntityGroup(groupUid, payload);
    setEntityGroups(current => current.map(row => row.uid === group.uid ? group : row));
  }

  function removeCableGroup(groupUid: string) {
    if (!canManageGroups || removingEntityGroupUids.includes(groupUid)) return;
    setError(null);
    setRemovingEntityGroupUids((current) => (current.includes(groupUid) ? current : [...current, groupUid]));
    deleteEntityGroup(groupUid)
      .then(() => {
        setEntityGroups((current) => current.filter((group) => group.uid !== groupUid));
        setSelectedEntityGroupUids((current) => current.filter((uid) => uid !== groupUid));
        setActiveEntityGroupUid((current) => (current === groupUid ? null : current));
        refreshEntityGroups();
      })
      .catch((requestError: Error) => setError(requestError.message))
      .finally(() => setRemovingEntityGroupUids((current) => current.filter((uid) => uid !== groupUid)));
  }

  function clearEntityGroupSelection() {
    setActiveEntityGroupUid(null);
    setSelectedEntityGroupUids([]);
    closeCableDetail();
  }

  function selectEntityGroup(groupUid: string, gesture: SelectionGesture) {
    setGroupActionMessage(null);
    setSelectedCabinetUid(null);
    setSelectedCabinetUids([]);
    closeCableDetail();
    if (isRemoveGesture(gesture, selectionMode)) {
      const nextSelection = selectedEntityGroupUids.filter((uid) => uid !== groupUid);
      setSelectedEntityGroupUids(nextSelection);
      if (activeEntityGroupUid === groupUid) setActiveEntityGroupUid(nextSelection.at(-1) ?? null);
      return;
    }

    if (isMultiGesture(gesture, selectionMode)) {
      setSelectedEntityGroupUids((current) => (current.includes(groupUid) ? current : [...current, groupUid]));
    } else {
      setSelectedEntityGroupUids([groupUid]);
    }
    setActiveEntityGroupUid(groupUid);
  }

  function toggleCableMembershipForSelectedGroups(cableUid: string) {
    if (!canEditSelectedGroups) return;
    const currentMembershipCount = selectedGroupCableMemberCounts.get(cableUid) ?? 0;
    setError(null);
    setGroupActionMessage(null);

    if (currentMembershipCount >= selectedEntityGroups.length) {
      let removedMemberships = 0;
      Promise.all(
        selectedEntityGroups.map((group) => {
          const hasCable = group.members.some((member) => member.entity_type === "cable" && member.entity_uid === cableUid);
          if (!hasCable) return Promise.resolve(group);
          removedMemberships += 1;
          return removeEntityGroupMembers(group.uid, [cableUid]);
        }),
      )
        .then(() => {
          setGroupActionMessage(
            `${removedMemberships} ${removedMemberships === 1 ? "cable membership" : "cable memberships"} removed from selected groups.`,
          );
          refreshEntityGroups();
        })
        .catch((requestError: Error) => setError(requestError.message));
      return;
    }

    let addedMemberships = 0;
    Promise.all(
      selectedEntityGroups.map((group) => {
        const hasCable = group.members.some((member) => member.entity_type === "cable" && member.entity_uid === cableUid);
        if (hasCable) return Promise.resolve(group);
        addedMemberships += 1;
        return addEntityGroupMembers(group.uid, [cableUid]);
      }),
    )
      .then(() => {
        setGroupActionMessage(
          `${addedMemberships} ${addedMemberships === 1 ? "cable membership" : "cable memberships"} added to selected groups.`,
        );
        refreshEntityGroups();
      })
      .catch((requestError: Error) => setError(requestError.message));
  }
  function applySelectedCablesToActiveGroup() {
    if (!canEditSelectedGroups || !selectedCableUids.length) return;
    const selectedUids = [...selectedCableUids];
    setError(null);
    setGroupActionMessage(null);

    if (selectionMode === "remove") {
      let removedMemberships = 0;
      const updates = selectedEntityGroups.map((group) => {
        const removeSet = new Set(selectedUids);
        const existingSelected = group.members.filter((member) => member.entity_type === "cable" && removeSet.has(member.entity_uid));
        removedMemberships += existingSelected.length;
        if (!existingSelected.length) return Promise.resolve(group);
        return removeEntityGroupMembers(group.uid, existingSelected.map(member => member.entity_uid));
      });
      Promise.all(updates)
        .then(() => {
          setGroupActionMessage(
            `${removedMemberships} ${removedMemberships === 1 ? "cable membership" : "cable memberships"} removed from ${selectedEntityGroups.length} ${selectedEntityGroups.length === 1 ? "group" : "groups"}.`,
          );
          refreshEntityGroups();
        })
        .catch((requestError: Error) => setError(requestError.message));
      return;
    }

    let addedMemberships = 0;
    const updates = selectedEntityGroups.map((group) => {
      const existing = new Set(group.members.filter((member) => member.entity_type === "cable").map((member) => member.entity_uid));
      const missingUids = selectedUids.filter((uid) => !existing.has(uid));
      addedMemberships += missingUids.length;
      if (!missingUids.length) return Promise.resolve(group);
      return addEntityGroupMembers(group.uid, missingUids);
    });
    Promise.all(updates)
      .then(() => {
        setGroupActionMessage(
          addedMemberships > 0
            ? `${addedMemberships} ${addedMemberships === 1 ? "cable membership" : "cable memberships"} added across ${selectedEntityGroups.length} ${selectedEntityGroups.length === 1 ? "group" : "groups"}.`
            : `Selected cables are already in the selected ${selectedEntityGroups.length === 1 ? "group" : "groups"}.`,
        );
        refreshEntityGroups();
      })
      .catch((requestError: Error) => setError(requestError.message));
  }
  function viewActiveGroupCables(groupUid?: string) {
    const tracker = selectedEntityGroups.find((group) => group.uid === groupUid && isTrackerWorkGroup(group));
    if (tracker) {
      const loadPage: CableDetailPageLoader = (offset, limit) => fetchEntityGroupCables(tracker.uid, { offset, limit });
      openCableDetail({ source: tracker.name, target: "Group cables" }, () => loadPage(0, 25), loadPage);
      return;
    }
    const cableGroups = selectedEntityGroups.filter((group) => group.entity_type === "cable" && !isTrackerWorkGroup(group));
    if (!cableGroups.length) return;
    const sourceLabel = cableGroups.length === 1 ? cableGroups[0].name : `${cableGroups.length} groups`;
    openCableDetail(
      { source: sourceLabel, target: "Group cables" },
      () =>
        Promise.all(cableGroups.map((group) => fetchEntityGroupCables(group.uid))).then((responses) =>
          mergeGroupCableDetails(sourceLabel, responses),
        ),
    );
  }

  function openCableDetail(
    route: { source: string; target: string },
    load: () => Promise<CableDetailResponse>,
    pageLoad: CableDetailPageLoader | null = null,
  ) {
    const requestId = cableDetailRequestRef.current + 1;
    cableDetailRequestRef.current = requestId;
    setCableDetail(null);
    setSelectedCableUid(null);
    setSelectedCableUids([]);
    setCableDetailRoute(route);
    setCableDetailPageLoader(() => pageLoad);
    setIsCableDetailLoading(true);
    setError(null);
    load()
      .then((nextCableDetail) => {
        if (cableDetailRequestRef.current !== requestId) return;
        setCableDetail(nextCableDetail);
        const firstCableUid = nextCableDetail.cables[0]?.uid ?? null;
        setSelectedCableUid(firstCableUid);
        setSelectedCableUids(firstCableUid ? [firstCableUid] : []);
      })
      .catch((requestError: Error) => {
        if (cableDetailRequestRef.current !== requestId) return;
        setError(requestError.message);
        setCableDetailRoute(null);
      })
      .finally(() => {
        if (cableDetailRequestRef.current === requestId) setIsCableDetailLoading(false);
      });
  }

  function closeCableDetail() {
    cableDetailRequestRef.current += 1;
    setCableDetail(null);
    setSelectedCableUid(null);
    setSelectedCableUids([]);
    setCableDetailRoute(null);
    setCableDetailPageLoader(null);
    setIsCableDetailLoading(false);
  }

  function requestCableDetailPage(offset: number, limit: number) {
    if (!cableDetailPageLoader) return;
    const requestId = cableDetailRequestRef.current + 1;
    cableDetailRequestRef.current = requestId;
    setIsCableDetailLoading(true);
    setError(null);
    cableDetailPageLoader(offset, limit)
      .then((nextCableDetail) => {
        if (cableDetailRequestRef.current !== requestId) return;
        setCableDetail(nextCableDetail);
        const firstCableUid = nextCableDetail.cables[0]?.uid ?? null;
        setSelectedCableUid(firstCableUid);
        setSelectedCableUids(firstCableUid ? [firstCableUid] : []);
      })
      .catch((requestError: Error) => {
        if (cableDetailRequestRef.current !== requestId) return;
        setError(requestError.message);
      })
      .finally(() => {
        if (cableDetailRequestRef.current === requestId) setIsCableDetailLoading(false);
      });
  }

  function selectDevice(device: Device) {
    const deviceUid = `${device.cabinet_id}:${device.rack_unit}`;
    setSelectedDeviceUid(deviceUid);
    setSelectedDeviceUids([deviceUid]);
    closeCableDetail();
    setError(null);
    loadDeviceConnections(deviceUid)
      .then(setDeviceDetail)
      .catch((requestError: Error) => setError(requestError.message));
  }

  function viewPortLayout(device: Device) {
    selectDevice(device);
    setCenterViewMode("port_layout");
  }

  function jumpToDevice(deviceUid: string) {
    const parsed = parseDeviceUid(deviceUid);
    if (!parsed) return;
    setMode("topology");
    setDataHall(parsed.dataHall);
    setSelectedCabinetUid(parsed.cabinetUid);
    setSelectedCabinetUids([parsed.cabinetUid]);
    setSelectedDeviceUid(parsed.deviceUid);
    setSelectedDeviceUids([parsed.deviceUid]);
    setDeviceScrollRequest((current) => current + 1);
    closeCableDetail();
    setError(null);
    loadDeviceConnections(parsed.deviceUid)
      .then(setDeviceDetail)
      .catch((requestError: Error) => setError(requestError.message));
  }

  function jumpToPort(portUid: string) {
    const parsed = parseDeviceUid(portUid);
    if (!parsed) return;
    jumpToDevice(parsed.deviceUid);
  }

  function refreshTopologyContext() {
    cabinetLayoutCacheRef.current = {};
    cabinetDetailCacheRef.current = {};
    cabinetDetailRequestCacheRef.current = {};
    cabinetConnectionSummaryCacheRef.current = {};
    cabinetConnectionSummaryRequestCacheRef.current = {};
    dataHallCableSummaryCacheRef.current = {};
    deviceDetailCacheRef.current = {};
    if (modeRef.current === "progress") {
      topologyProgressRefreshRef.current = true;
      return;
    }
    if (selectedCabinetUid) {
      loadCabinetDetail(selectedCabinetUid)
        .then(setDetail)
        .catch((requestError: Error) => setError(requestError.message));
    }
    if (selectedCabinetUids.length > 1) {
      loadCabinetConnectionSummaries(selectedCabinetUids)
        .then(setSelectedCabinetDetails)
        .catch((requestError: Error) => setError(requestError.message));
    }
    if (selectedDeviceUids.length > 1) {
      Promise.all(selectedDeviceUids.map(loadDeviceConnections))
        .then(setSelectedDeviceDetails)
        .catch((requestError: Error) => setError(requestError.message));
    }
    fetchCabinetLayout(dataHall)
      .then((layout) => {
        cabinetLayoutCacheRef.current[dataHall] = layout;
        setCabinets(layout);
      })
      .catch((requestError: Error) => setError(requestError.message));
  }

  function selectCabinet(cabinetUid: string, gesture: SelectionGesture) {
    const isRemoveIntent = isRemoveGesture(gesture, selectionMode);

    if (mode === "groups") {
      setGroupActionMessage(null);
      setSelectedCabinetUid(cabinetUid);
      closeCableDetail();
      clearDeviceSelection();
      if (isRemoveIntent) {
        setSelectedCabinetUids((current) => current.includes(cabinetUid) ? current.filter((uid) => uid !== cabinetUid) : [...current, cabinetUid]);
        return;
      }
      if (isMultiGesture(gesture, selectionMode)) {
        setSelectedCabinetUids((current) => current.includes(cabinetUid) ? current : [...current, cabinetUid]);
      } else {
        setSelectedCabinetUids([cabinetUid]);
      }
      return;
    }

    if (isRemoveIntent) {
      const nextSelection = selectedCabinetUids.filter((uid) => uid !== cabinetUid);
      setSelectedCabinetUids(nextSelection);
      if (selectedCabinetUid === cabinetUid) {
        setSelectedCabinetUid(nextSelection.at(-1) ?? null);
        if (!nextSelection.length) setDetail(null);
      }
      return;
    }

    if (isMultiGesture(gesture, selectionMode)) {
      setSelectedCabinetUids((current) => (current.includes(cabinetUid) ? current : [...current, cabinetUid]));
    } else {
      setSelectedCabinetUids([cabinetUid]);
    }
    setSelectedCabinetUid(cabinetUid);
    closeCableDetail();
    clearDeviceSelection();
  }

  function selectProject(projectUid: string) {
    const nextProject = projectCatalog?.projects.find((project) => project.uid === projectUid);
    setSelectedProjectUid(projectUid);
    if (projectUid !== selectedProjectUid) setFdpCabinets([]);
    const nextDataHall = nextProject?.data_halls[0] ?? FALLBACK_DATA_HALLS[0];
    setDataHall(nextDataHall);
    clearSelection();
    setError(null);
    setIsLoading(nextProject?.status === "active");
    setCabinets([]);
    setDataHallCableSummary(null);
    cabinetLayoutCacheRef.current = {};
    cabinetDetailCacheRef.current = {};
    cabinetDetailRequestCacheRef.current = {};
    cabinetConnectionSummaryCacheRef.current = {};
    cabinetConnectionSummaryRequestCacheRef.current = {};
    dataHallCableSummaryCacheRef.current = {};
    deviceDetailCacheRef.current = {};
    setMode("topology");
  }

  function prefetchCabinet(cabinetUid: string) {
    if (selectionMode !== "single" || selectedCabinetUids.length > 0) return;
    if (cabinetDetailCacheRef.current[cabinetUid] || cabinetDetailRequestCacheRef.current[cabinetUid]) return;
    loadCabinetDetail(cabinetUid, { showLoading: false }).catch(() => {
      // Background prefetch should not interrupt the active workflow.
    });
  }

  function selectDeviceWithGesture(device: Device, gesture: SelectionGesture) {
    const deviceUid = `${device.cabinet_id}:${device.rack_unit}`;
    if (isRemoveGesture(gesture, selectionMode)) {
      const nextSelection = selectedDeviceUids.filter((uid) => uid !== deviceUid);
      setSelectedDeviceUids(nextSelection);
      if (selectedDeviceUid === deviceUid) {
        setSelectedDeviceUid(nextSelection.at(-1) ?? null);
        setDeviceDetail(null);
        setCenterViewMode("cabinet_map");
      }
      return;
    }

    if (isMultiGesture(gesture, selectionMode)) {
      setSelectedDeviceUids((current) => (current.includes(deviceUid) ? current : [...current, deviceUid]));
    } else {
      setSelectedDeviceUids([deviceUid]);
    }
    setSelectedDeviceUid(deviceUid);
    closeCableDetail();
    setError(null);
    loadDeviceConnections(deviceUid)
      .then(setDeviceDetail)
      .catch((requestError: Error) => setError(requestError.message));
  }

  function selectCable(cableUid: string, gesture: SelectionGesture) {
    if (isRemoveGesture(gesture, selectionMode)) {
      const nextSelection = selectedCableUids.filter((uid) => uid !== cableUid);
      setSelectedCableUids(nextSelection);
      if (selectedCableUid === cableUid) setSelectedCableUid(nextSelection.at(-1) ?? null);
      return;
    }

    if (isMultiGesture(gesture, selectionMode)) {
      setSelectedCableUids((current) => (current.includes(cableUid) ? current : [...current, cableUid]));
    } else {
      setSelectedCableUids([cableUid]);
    }
    setSelectedCableUid(cableUid);
  }


  function selectCableRange(cableUids: string[], anchorCableUid: string, gesture: SelectionGesture) {
    if (!cableUids.length) return;
    if (isRemoveGesture(gesture, selectionMode)) {
      const removeSet = new Set(cableUids);
      const nextSelection = selectedCableUids.filter((uid) => !removeSet.has(uid));
      setSelectedCableUids(nextSelection);
      setSelectedCableUid(nextSelection.at(-1) ?? null);
      return;
    }
    setSelectedCableUids((current) => [...new Set([...current, ...cableUids])]);
    setSelectedCableUid(anchorCableUid);
  }

  function setCableSelection(cableUids: string[], primaryCableUid: string | null) {
    setSelectedCableUids([...new Set(cableUids)]);
    setSelectedCableUid(primaryCableUid);
  }
  function handleOperationResponse(response: OperationResponse, options: { recordUndo?: boolean } = {}) {
    const shouldRecordUndo = options.recordUndo ?? true;
    applyOperation(response.operation);
    updateOperationCursor(response.version);
    setLastSavedVersion(response.version);
    setLastSavedAt(new Date().toLocaleTimeString());
    if (shouldRecordUndo) {
      setUndoStack((current) => [...current, response.operation]);
      setRedoStack([]);
    }
    setOperationList((current) =>
      current
        ? {
            ...current,
            operations: [...current.operations.filter((operation) => operation.opId !== response.operation.opId), response.operation],
            version: response.version,
            total: Math.max(current.total, current.operations.length) + 1,
          }
        : current,
    );
  }

  function submitOperation(
    operation: Promise<OperationResponse>,
    options: {
      onError?: () => void;
      onSuccess?: (response: OperationResponse) => void;
      recordUndo?: boolean;
    } = {},
  ) {
    setPendingSaveCount((current) => current + 1);
    setError(null);
    operation
      .then((response) => {
        handleOperationResponse(response, { recordUndo: options.recordUndo });
        options.onSuccess?.(response);
      })
      .catch((requestError: Error) => {
        setError(requestError.message);
        options.onError?.();
      })
      .finally(() => setPendingSaveCount((current) => Math.max(0, current - 1)));
  }

  function submitBulkOperation(
    operation: Promise<BulkOperationResponse>,
    options: {
      onError?: () => void;
      onSuccess?: (response: BulkOperationResponse) => void;
      recordUndo?: boolean;
    } = {},
  ) {
    const shouldRecordUndo = options.recordUndo ?? true;
    setPendingSaveCount((current) => current + 1);
    setError(null);
    operation
      .then((response) => {
        for (const nextOperation of response.operations) {
          applyOperation(nextOperation);
        }
        updateOperationCursor(response.version);
        setLastSavedVersion(response.version);
        setLastSavedAt(new Date().toLocaleTimeString());
        if (shouldRecordUndo && response.operations.length) {
          setUndoStack((current) => [...current, ...response.operations]);
          setRedoStack([]);
        }
        setOperationList((current) =>
          current
            ? {
                ...current,
                operations: [
                  ...current.operations.filter(
                    (operation) => !response.operations.some((nextOperation) => nextOperation.opId === operation.opId),
                  ),
                  ...response.operations,
                ],
                version: response.version,
                total: Math.max(current.total, current.operations.length) + response.operations.length,
              }
            : current,
        );
        options.onSuccess?.(response);
      })
      .catch((requestError: Error) => {
        setError(requestError.message);
        options.onError?.();
      })
      .finally(() => setPendingSaveCount((current) => Math.max(0, current - 1)));
  }

  function runClientUndo() {
    const operation = undoStack.at(-1);
    if (!operation || pendingSaveCount > 0) return;
    const undoRequest = operationRequestForValues(operation, operation.before);
    if (!undoRequest) return;
    setUndoStack((current) => current.slice(0, -1));
    submitOperation(undoRequest, {
      recordUndo: false,
      onError: () => setUndoStack((current) => [...current, operation]),
      onSuccess: () => setRedoStack((current) => [...current, operation]),
    });
  }

  function runClientRedo() {
    const operation = redoStack.at(-1);
    if (!operation || pendingSaveCount > 0) return;
    const redoRequest = operationRequestForValues(operation, operation.after);
    if (!redoRequest) return;
    setRedoStack((current) => current.slice(0, -1));
    submitOperation(redoRequest, {
      recordUndo: false,
      onError: () => setRedoStack((current) => [...current, operation]),
      onSuccess: () => setUndoStack((current) => [...current, operation]),
    });
  }

  function refreshOperations() {
    setError(null);
    fetchOperations()
      .then((operations) => {
        setOperationList(operations);
        updateOperationCursor(operations.version);
      })
      .catch((requestError: Error) => setError(requestError.message));
  }

  function pollOperations() {
    const after = lastSeenOperationIdRef.current;
    if (after == null || isPollingOperationsRef.current) return;
    isPollingOperationsRef.current = true;
    fetchOperations(100, after)
      .then((nextOperations) => {
        if (nextOperations.version <= (lastSeenOperationIdRef.current ?? 0)) return;
        if (!nextOperations.operations.length) {
          updateOperationCursor(nextOperations.version);
          return;
        }
        for (const operation of nextOperations.operations) {
          applyOperation(operation);
        }
        const latestVersion = nextOperations.version;
        updateOperationCursor(latestVersion);
        setLastSavedVersion(latestVersion);
        setLastSavedAt(new Date().toLocaleTimeString());
        setOperationList((current) =>
          current
            ? {
                ...current,
                operations: [
                  ...current.operations.filter(
                    (operation) => !nextOperations.operations.some((nextOperation) => nextOperation.opId === operation.opId),
                  ),
                  ...nextOperations.operations,
                ],
                version: latestVersion,
                total: Math.max(current.total, current.operations.length) + nextOperations.operations.length,
              }
            : nextOperations,
        );
        refreshTopologyContext();
      })
      .catch((requestError: Error) => setError(requestError.message))
      .finally(() => {
        isPollingOperationsRef.current = false;
      });
  }

  function updateOperationCursor(version: number) {
    const nextVersion = Math.max(lastSeenOperationIdRef.current ?? 0, version);
    lastSeenOperationIdRef.current = nextVersion;
    setOperationCursorVersion(nextVersion);
  }

  function applyOperation(operation: Operation) {
    const values = operation.after;
    if (operation.entityType === "cabinet") {
      const lifecycleStatus = asString(values.lifecycle_status);
      if (!lifecycleStatus) return;
      setCabinets((current) =>
        current.map((cabinet) =>
          cabinet.cabinet_uid === operation.entityId ? { ...cabinet, lifecycle_status: lifecycleStatus } : cabinet,
        ),
      );
      cabinetLayoutCacheRef.current = Object.fromEntries(
        Object.entries(cabinetLayoutCacheRef.current).map(([hall, layout]) => [
          hall,
          layout.map((cabinet) =>
            cabinet.cabinet_uid === operation.entityId ? { ...cabinet, lifecycle_status: lifecycleStatus } : cabinet,
          ),
        ]),
      );
      setDetail((current) =>
        current && current.cabinet.cabinet_uid === operation.entityId
          ? { ...current, cabinet: { ...current.cabinet, lifecycle_status: lifecycleStatus } }
          : current,
      );
      cabinetDetailCacheRef.current = Object.fromEntries(
        Object.entries(cabinetDetailCacheRef.current).map(([cabinetUid, cachedDetail]) => [
          cabinetUid,
          cachedDetail.cabinet.cabinet_uid === operation.entityId
            ? { ...cachedDetail, cabinet: { ...cachedDetail.cabinet, lifecycle_status: lifecycleStatus } }
            : cachedDetail,
        ]),
      );
      return;
    }

    if (operation.entityType === "device") {
      const lifecycleStatus = asString(values.lifecycle_status);
      if (!lifecycleStatus) return;
      const updateDevices = (devices: Device[]) =>
        devices.map((device) =>
          `${device.cabinet_id}:${device.rack_unit}`.toUpperCase() === operation.entityId.toUpperCase()
            ? { ...device, lifecycle_status: lifecycleStatus }
            : device,
        );
      setDetail((current) => {
        if (!current) return current;
        return {
          ...current,
          devices: updateDevices(current.devices),
        };
      });
      cabinetDetailCacheRef.current = Object.fromEntries(
        Object.entries(cabinetDetailCacheRef.current).map(([cabinetUid, cachedDetail]) => [
          cabinetUid,
          { ...cachedDetail, devices: updateDevices(cachedDetail.devices) },
        ]),
      );
      return;
    }

    if (operation.entityType === "cable") {
      setCableDetail((current) => {
        if (!current) return current;
        return {
          ...current,
          cables: current.cables.map((cable) =>
            cable.uid === operation.entityId
              ? {
                  ...cable,
                  status: asString(values.status) ?? cable.status,
                  length_used_meters:
                    typeof values.length_used_meters === "number" ? values.length_used_meters : cable.length_used_meters,
                  length_meters:
                    typeof values.length_used_meters === "number" ? values.length_used_meters : cable.length_meters,
                  note: asString(values.note) ?? cable.note,
                  current_phase: "current_phase" in values ? (values.current_phase as typeof cable.current_phase) : cable.current_phase,
                  progress: "progress" in values ? (values.progress as typeof cable.progress) : cable.progress,
                }
              : cable,
          ),
        };
      });
    }
  }

  const cableOverlay = (
    <CableDetailOverlay
      cableDetail={cableDetail}
      isLoading={isCableDetailLoading}
      routeLabel={cableDetailRoute}
      selectedCableUid={selectedCableUid}
      selectedCableUids={selectedCableUidSet}
      selectionMode={selectionMode}
      canEdit={canEdit}
      expectedVersion={operationCursorVersion}
      topologyEnums={topologyEnums}
      onClose={closeCableDetail}
      onPageRequest={cableDetailPageLoader ? requestCableDetailPage : undefined}
      onSelectCable={(cable, gesture) => selectCable(cable.uid, gesture)}
      onSelectCableRange={selectCableRange}
      onSetCableSelection={setCableSelection}
      onCableUpdated={handleOperationResponse}
      selectorLabel={mode === "groups" && selectedEntityGroups.length > 0 ? selectedEntityGroups.length === 1 ? `Selecting cables for ${activeEntityGroup?.name ?? "active group"}` : `Selecting cables for ${selectedEntityGroups.length} groups` : null}
      selectorMessage={mode === "groups" ? groupActionMessage : null}
      groupMemberCounts={mode === "groups" ? selectedGroupCableMemberCounts : undefined}
      selectedGroupCount={mode === "groups" ? selectedEntityGroups.length : 0}
      onAddSelectedToGroup={canEditSelectedGroups ? applySelectedCablesToActiveGroup : undefined}
      onToggleGroupMembership={canEditSelectedGroups ? toggleCableMembershipForSelectedGroups : undefined}
      canAddSelectedToGroup={canEditSelectedGroups && selectedCableUids.length > 0}
    />
  );

  return (
    <FdpRackLabels.Provider value={fdpRackLabels}>
    <main className={`app-shell selection-mode-${selectionMode} app-mode-${mode}`}>
      <header className="topbar">
        <div>
          <span className="eyebrow">{t("app.name")}</span>
          <h1>{mode === "progress" ? t("progress.title") : mode === "workforce" ? "HR & Crew Management" : mode === "projects" ? "Select Project" : mode === "groups" ? "Entity Groups" : mode === "routing" ? "Pathway Routing" : mode === "topology" ? t("app.topologyTitle") : mode === "operations" ? "Operation Log" : t("app.validationTitle")}</h1>
        </div>
        <div className="topbar-controls" role="group" aria-label="Application controls" tabIndex={0}>
          <button className="project-select-button" onClick={() => setMode("projects")} type="button">
            <span>Select Project</span>
            <b>{selectedProject?.uid ?? "Project"}</b>
          </button>
          <div className="segmented-control" role="tablist" aria-label={t("settings.label")}>
            <button className={mode === "topology" ? "is-active" : ""} onClick={() => setMode("topology")}>
              {t("view.topology")}
            </button>
            <button className={mode === "progress" ? "is-active" : ""} onClick={() => { closeCableDetail(); setError(null); setMode("progress"); }}>
              {t("progress.tab")}
            </button>
            <button className={mode === "groups" ? "is-active" : ""} onClick={() => setMode("groups")}>
              Groups
            </button>
            {SHOW_STANDALONE_ROUTING && <button className={mode === "routing" ? "is-active" : ""} onClick={() => setMode("routing")}>
              Routing
            </button>}
            <button className={mode === "validation" ? "is-active" : ""} onClick={() => setMode("validation")}>
              {t("view.validation")}
            </button>
            <button className={mode === "operations" ? "is-active" : ""} onClick={() => setMode("operations")}>
              Operations
            </button>
            <button className={mode === "workforce" ? "is-active" : ""} onClick={() => setMode("workforce")}>
              Workforce
            </button>
          </div>
          <label className="settings-control">
            <span>{t("settings.language")}</span>
            <select value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
              <option value="en">{t("settings.english")}</option>
              <option value="zh-CN">{t("settings.chineseSimplified")}</option>
            </select>
          </label>
          <div className="role-pill">{currentUser ? t(`auth.role.${currentUser.role}`) : t("auth.loading")}</div>
          <div className="segmented-control selection-mode-control" role="group" aria-label="Selection mode">
            <button className={selectionMode === "single" ? "is-active" : ""} onClick={() => setSelectionMode("single")}>
              Pointer
            </button>
            <button className={selectionMode === "multi" ? "is-active" : ""} onClick={() => setSelectionMode("multi")}>
              Multi
            </button>
            <button className={selectionMode === "remove" ? "is-active" : ""} onClick={() => setSelectionMode("remove")}>
              Remove
            </button>
          </div>
          <div className="segmented-control" role="group" aria-label="Operations">
            <button disabled={mode === "routing" || !canEdit || pendingSaveCount > 0 || undoStack.length === 0} onClick={runClientUndo}>
              Undo
            </button>
            <button disabled={mode === "routing" || !canEdit || pendingSaveCount > 0 || redoStack.length === 0} onClick={runClientRedo}>
              Redo
            </button>
          </div>
          <div className="role-pill" title={lastSavedAt ? `Last saved at ${lastSavedAt}` : undefined}>
            {pendingSaveCount > 0 ? "Saving" : "Saved"}
          </div>
        </div>
      </header>

      {error && mode !== "workforce" ? <div className="error-banner">{error}</div> : null}

      {mode === "projects" ? (
        projectCatalog ? (
          <ProjectSelectionPage
            projects={projectCatalog.projects}
            selectedProjectUid={selectedProject?.uid ?? projectCatalog.default_project_uid}
            onSelectProject={selectProject}
          />
        ) : (
          <section className="project-page loading-pane">Loading projects</section>
        )
      ) : mode === "workforce" ? (
        <Suspense fallback={<section className="wf-page">Loading workforce…</section>}><WorkforcePage key={selectedProject?.uid ?? "LBB01"} project={selectedProject?.uid ?? "LBB01"} user={currentUser} /></Suspense>
      ) : mode === "progress" ? (
        <>
          {selectedProject && currentUser && <Suspense fallback={<section className="loading-pane">{t("progress.loading")}</section>}>
            <CableProgressPage key={selectedProject.uid + ":" + (currentUser?.uid ?? "")} project={selectedProject.uid}
              cacheUser={currentUser?.uid ?? ""} revision={lastSavedVersion} onOpenPair={viewProgressCables}
              canEdit={canEdit} canManage={currentUser?.role === "manager"} onSaved={handleProgressSaved} />
          </Suspense>}
          {cableOverlay}
        </>
      ) : SHOW_STANDALONE_ROUTING && mode === "routing" ? (
        <RoutingPage project={selectedProject?.uid ?? "LBB01"} building={selectedProject?.building_id ?? "A"} hall={dataHall} canManage={canManageGroups} />
      ) : mode === "validation" ? (
        <ValidationView canValidate={currentUser?.role === "manager"} onJumpToDevice={jumpToDevice} onJumpToPort={jumpToPort} />
      ) : mode === "operations" ? (
        <OperationDebugView initialOperationList={operationList} />
      ) : (
        <div className={`workspace ${showPathwayInspector ? "routing-inspecting" : ""}`}>
          {!isProjectTopologyAvailable ? (
            <section className="side-pane unavailable-side-pane">
              <span className="eyebrow">Project Status</span>
              <h1>{selectedProject?.name ?? "Project"}</h1>
              <p className="empty-state">
                Unable to connect to a topology database or service for this project.
              </p>
              {selectedProject?.loading_instructions.length ? (
                <ul className="project-instruction-list">
                  {selectedProject.loading_instructions.map((instruction) => (
                    <li key={instruction}>{instruction}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : mode === "groups" ? (
            <EntityGroupsPanel
              projectUid={selectedProject?.uid ?? "LBB01"}
              groups={entityGroups}
              activeGroupUid={activeEntityGroupUid}
              selectedGroupUids={selectedEntityGroupUids}
              selectedCableUids={selectedCableUids}
              mapSelectedRackUids={selectedCabinetUids}
              selectionMode={selectionMode}
              canManage={canManageGroups}
              cableSourceGroups={cableSourceGroups}
              isLoading={isEntityGroupDataLoading}
              removingGroupUids={removingEntityGroupUids}
              isCreatingFromCableGroup={isCreatingFromCableGroup}
              isCreatingMissingCableGroups={isCreatingMissingCableGroups}
              onCreateGroup={createCableGroup}
              onUpdateGroup={updateCableGroup}
              onDeleteGroup={removeCableGroup}
              onSelectGroup={selectEntityGroup}
              onClearGroupSelection={clearEntityGroupSelection}
              onAddSelectedCables={applySelectedCablesToActiveGroup}
              onCreateFromCableGroup={createCableGroupFromSourceGroup}
              onCreateFromCableGroups={createCableGroupsFromSourceGroups}
            />
          ) : (
            <CabinetDetailsPanel
              detail={detail}
              dataHall={dataHall}
              cabinets={cabinets}
              selectedCabinetUids={selectedCabinetUids}
              selectedDeviceUid={selectedDeviceUid}
              selectedDeviceUids={selectedDeviceUids}
              deviceDetail={deviceDetail}
              selectedDeviceDetails={selectedDeviceDetails}
              deviceScrollRequest={deviceScrollRequest}
              connectedDeviceUids={connectedDeviceUids}
              onSelectDevice={selectDeviceWithGesture}
              onViewPortLayout={viewPortLayout}
              onViewProgress={selectedCabinetUids.length ? () => openSelectionProgress({
                title: selectedCabinetUids.length > 1
                  ? t("progress.selectedRacks", { count: selectedCabinetUids.length })
                  : fdpRackLabels.get(selectedCabinetUids[0]) ?? selectedCabinetUids[0],
                cabinet_uids: selectedCabinetUids,
              }) : undefined}
              onViewDeviceCables={viewDeviceConnectionCables}
              activePortLayoutDeviceUid={centerViewMode === "port_layout" ? selectedDeviceUid : null}
              onShowCabinetMap={() => setCenterViewMode("cabinet_map")}
              onClearDeviceSelection={clearDeviceSelection}
              canEdit={canEdit}
              expectedVersion={operationCursorVersion}
              lifecycleStatuses={topologyEnums?.lifecycle_statuses ?? []}
              onStatusChanged={submitOperation}
              onBulkStatusChanged={submitBulkOperation}
              changeOrderStatsByCabinet={changeOrderStatsByCabinet}
              onViewChangeOrderCables={viewCabinetChangeOrderCables}
            />
          )}
          <div ref={setPathwayInspectorHost} className="routing-left-host" hidden={!showPathwayInspector} />
          {!isProjectTopologyAvailable ? (
            <ProjectUnavailablePane project={selectedProject} />
          ) : isLoading && !showConceptualRoutes ? (
            <section className="map-pane loading-pane">{t("common.loading", { target: dataHall })}</section>
          ) : (
            <div className={`map-stack ${selectedDevice ? "has-center-toggle" : ""}`}>
              {selectedDevice ? (
                <button
                  className="center-view-toggle view-toggle-button"
                  onClick={() => setCenterViewMode(centerViewMode === "port_layout" ? "cabinet_map" : "port_layout")}
                  type="button"
                >
                  {centerViewMode === "port_layout" ? t("map.cabinetMap") : t("portLayout.title")}
                </button>
              ) : null}
              {centerViewMode === "port_layout" ? (
                <DevicePortLayout
                  cableDetail={cableDetail}
                  device={selectedDevice}
                  selectedCable={selectedCable}
                />
              ) : (
                <CabinetMap
                  routingInspectorHost={routingInspectorHost}
                  pathwayInspectorHost={pathwayInspectorHost}
                  onRoutingInspectorActiveChange={setRoutingInspectorActive}
                  onPathwayInspectorActiveChange={setPathwayInspectorActive}
                  canManage={canManageGroups}
                  project={selectedProject?.uid ?? "LBB01"}
                  building={selectedProject?.building_id ?? "A"}
                  onOpenRouting={SHOW_STANDALONE_ROUTING ? () => setMode("routing") : undefined}
                  onViewProgress={openSelectionProgress}
                  showRoutes={showConceptualRoutes}
                  onShowRoutesChange={setShowConceptualRoutes}
                  selectionMode={selectionMode}
                  cabinets={cabinets}
                  connectedDataHallCounts={connectedDataHallCounts}
                  dataHallBadges={groupDataHallBadges}
                  dataHall={dataHall}
                  dataHalls={dataHalls}
                  selectedCabinetUid={mapSelectedCabinetUid}
                  selectedCabinetUids={mapSelectedCabinetUidSet}
                  selectedDeviceCabinetUid={deviceDetail?.source_cabinet_uid ?? null}
                  connectedCabinetUids={connectedCabinetUids}
                  connectedCabinetCounts={cabinetConnectionCounts}
                  addedCabinetUids={groupAddedCabinetUidSet}
                  removedCabinetUids={groupRemovedCabinetUidSet}
                  addedConnectedCabinetCounts={groupAddedConnectionCounts}
                  reducedConnectedCabinetCounts={groupReducedConnectionCounts}
                  lostConnectedCabinetUids={groupLostNeighborUids}
                  isDeviceMode={Boolean(selectedDeviceUid)}
                  isDataLoading={isLoading || pendingCabinetDetailCount > 0}
                  mapSize={mapSize}
                  progressDisplay={mapProgressDisplay}
                  changeOrderStats={changeOrderStatsByCabinet}
                  changeOrderOptions={changeOrderOptions}
                  selectedChangeOrderNumbers={selectedChangeOrderNumberSet}
                  modeHint={mode === "groups" ? activeEntityGroup ? "Click cabinets to inspect candidate cables for this group" : "Select a group to view or edit its cable members" : null}
                  onSelectCabinet={selectCabinet}
                  onPrefetchCabinet={prefetchCabinet}
                  onClearSelection={clearSelection}
                  onDataHallChange={setDataHall}
                  onMapSizeChange={setMapSize}
                  onProgressDisplayChange={setMapProgressDisplay}
                  onChangeOrderSelectionChange={setSelectedChangeOrderNumbers}
                />
              )}
              {cableOverlay}
              {progressSelection && selectedProject && <SelectionProgressDashboard
                project={selectedProject.uid} selection={progressSelection} revision={lastSavedVersion}
                canEdit={canEdit} onSaved={handleProgressSaved}
                onClose={() => setProgressSelection(null)} />}
            </div>
          )}
          <div className="routing-right-slot">
            <div ref={setRoutingInspectorHost} className="routing-inspector-host" hidden={!showRoutingInspector} />
            <div className="routing-connections-slot" hidden={showRoutingInspector}>
          {!isProjectTopologyAvailable ? (
            <section className="side-pane unavailable-side-pane">
              <span className="eyebrow">Database</span>
              <h2>Service unavailable</h2>
              <p className="empty-state">
                {selectedProject?.runtime_database_path
                  ? `No active topology service is connected for ${selectedProject.name}. Expected runtime: ${selectedProject.runtime_database_path}.`
                  : "No active topology service is connected for this project."}
              </p>
            </section>
          ) : mode === "groups" && selectedEntityGroups.length > 0 && selectedCabinetUids.length === 0 ? (
            <EntityGroupSummaryPanel
              groups={entityGroups}
              selectedGroups={selectedEntityGroups}
              cableDetails={groupCableDetails}
              isLoading={isGroupCableDetailLoading}
              onViewCables={viewActiveGroupCables}
            />
          ) : (
            <CabinetConnectionsPanel
              detail={detail}
              fdpRackLabels={fdpRackLabels}
              selectedCabinetDetails={selectedCabinetDetails}
              deviceDetail={deviceDetail}
              selectedDeviceDetails={selectedDeviceDetails}
              dataHallCableSummary={dataHallCableSummary}
              onViewCables={viewConnectionCables}
              onViewDeviceCables={viewDeviceConnectionCables}
              onViewDataHallCables={viewDataHallCables}
              headingOverride={mode === "groups" && selectedCabinetUids.length > 0 ? `${selectedCabinetUids.length} selected ${selectedCabinetUids.length === 1 ? "cabinet" : "cabinets"}` : null}
              guidance={canEditSelectedGroups && selectedCabinetUids.length > 0 && activeEntityGroup && selectedEntityGroupUids.length === 1 ? `Open a cable list from these cabinets, select candidate cables, then use Add selected to add members to ${activeEntityGroup.name}.` : null}
            />
          )}
            </div>
          </div>
        </div>
      )}
    </main>
    </FdpRackLabels.Provider>
  );
}


function ProjectUnavailablePane({ project }: { project: ProjectMetadata | null }) {
  return (
    <section className="map-pane project-unavailable-pane">
      <div>
        <span className="eyebrow">Topology</span>
        <h2>Unable to connect to database/service</h2>
        <p>
          {project
            ? `${project.name} is configured in the project catalog, but its topology runtime is not available yet.`
            : "The selected project does not have an active topology runtime."}
        </p>
        {project?.source_files.length ? (
          <dl>
            <div>
              <dt>Configured source</dt>
              <dd>{project.source_files[0].path}</dd>
            </div>
            <div>
              <dt>Expected runtime</dt>
              <dd>{project.runtime_database_path}</dd>
            </div>
          </dl>
        ) : null}
      </div>
    </section>
  );
}


function ProjectSelectionPage({
  projects,
  selectedProjectUid,
  onSelectProject,
}: {
  projects: ProjectMetadata[];
  selectedProjectUid: string;
  onSelectProject: (projectUid: string) => void;
}) {
  const selectedProject = projects.find((project) => project.uid === selectedProjectUid) ?? projects[0];
  if (!selectedProject) return null;

  return (
    <section className="project-page" aria-label="Project selection">
      <div className="project-map-panel">
        <svg className="project-state-map" viewBox="0 0 960 560" role="img" aria-label="United States project map">
          <rect className="project-map-water" x="0" y="0" width="960" height="560" />
          {US_STATE_BOXES.map((state) => {
            const rect = stateMapRect(state);
            return (
              <g className="project-state" key={state.code}>
                <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} />
                <text x={rect.x + rect.width / 2} y={rect.y + rect.height / 2 + 4}>{state.code}</text>
              </g>
            );
          })}
          {projects.map((project) => {
            const point = projectMapPoint(project.location.longitude, project.location.latitude);
            const isSelected = project.uid === selectedProject.uid;
            return (
              <g
                aria-label={`Select ${project.name}`}
                className={`project-map-pin ${isSelected ? "is-selected" : ""}`}
                key={project.uid}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectProject(project.uid);
                  }
                }}
                onClick={() => onSelectProject(project.uid)}
                role="button"
                tabIndex={0}
              >
                <title>{`${project.name} - ${project.location.city}, ${project.location.state}`}</title>
                <circle cx={point.x} cy={point.y} r={isSelected ? 12 : 9} />
                <circle className="project-map-pin-core" cx={point.x} cy={point.y} r={3.5} />
                <text x={point.x + 14} y={point.y - 10}>{project.uid}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="project-page-sidebar">
        <div className="project-list" role="list">
          {projects.map((project) => (
            <button
              className={`project-card ${project.uid === selectedProject.uid ? "is-selected" : ""}`}
              key={project.uid}
              onClick={() => onSelectProject(project.uid)}
              type="button"
            >
              <span className="project-card-title">{project.name}</span>
              <span>{project.location.city || project.location.state ? `${project.location.city}, ${project.location.state}` : project.campus}</span>
              <b>{project.status.replaceAll("_", " ")}</b>
            </button>
          ))}
        </div>
        <div className="project-meta">
          <span className="eyebrow">Selected Project</span>
          <h2>{selectedProject.name}</h2>
          <dl>
            <div>
              <dt>Owner</dt>
              <dd>{selectedProject.owner || "Unknown"}</dd>
            </div>
            <div>
              <dt>Campus</dt>
              <dd>{selectedProject.campus || "Unassigned"}</dd>
            </div>
            <div>
              <dt>Location</dt>
              <dd>{selectedProject.address || `${selectedProject.location.city}, ${selectedProject.location.state}`}</dd>
            </div>
            <div>
              <dt>Sections</dt>
              <dd>{selectedProject.data_halls.join(", ") || "None"}</dd>
            </div>
            <div>
              <dt>Runtime</dt>
              <dd>{selectedProject.runtime_database_path}</dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}


type StateBox = {
  code: string;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
};

const US_STATE_BOXES: StateBox[] = [
  { code: "WA", minLon: -124.8, maxLon: -116.9, minLat: 45.5, maxLat: 49.1 },
  { code: "OR", minLon: -124.6, maxLon: -116.5, minLat: 42, maxLat: 46.3 },
  { code: "CA", minLon: -124.5, maxLon: -114.1, minLat: 32.5, maxLat: 42 },
  { code: "ID", minLon: -117.3, maxLon: -111, minLat: 42, maxLat: 49 },
  { code: "NV", minLon: -120, maxLon: -114, minLat: 35, maxLat: 42 },
  { code: "AZ", minLon: -114.9, maxLon: -109, minLat: 31.3, maxLat: 37 },
  { code: "MT", minLon: -116.1, maxLon: -104, minLat: 44.4, maxLat: 49 },
  { code: "WY", minLon: -111.1, maxLon: -104, minLat: 41, maxLat: 45 },
  { code: "UT", minLon: -114.1, maxLon: -109, minLat: 37, maxLat: 42 },
  { code: "CO", minLon: -109.1, maxLon: -102, minLat: 37, maxLat: 41 },
  { code: "NM", minLon: -109.1, maxLon: -103, minLat: 31.3, maxLat: 37 },
  { code: "ND", minLon: -104.1, maxLon: -96.5, minLat: 45.9, maxLat: 49 },
  { code: "SD", minLon: -104.1, maxLon: -96.4, minLat: 42.5, maxLat: 45.9 },
  { code: "NE", minLon: -104.1, maxLon: -95.3, minLat: 40, maxLat: 43.1 },
  { code: "KS", minLon: -102.1, maxLon: -94.6, minLat: 37, maxLat: 40.1 },
  { code: "OK", minLon: -103, maxLon: -94.4, minLat: 33.6, maxLat: 37.1 },
  { code: "TX", minLon: -106.7, maxLon: -93.5, minLat: 25.8, maxLat: 36.6 },
  { code: "MN", minLon: -97.3, maxLon: -89.5, minLat: 43.5, maxLat: 49.4 },
  { code: "IA", minLon: -96.7, maxLon: -90.1, minLat: 40.4, maxLat: 43.6 },
  { code: "MO", minLon: -95.8, maxLon: -89.1, minLat: 36, maxLat: 40.7 },
  { code: "AR", minLon: -94.7, maxLon: -89.6, minLat: 33, maxLat: 36.5 },
  { code: "LA", minLon: -94.1, maxLon: -88.8, minLat: 29, maxLat: 33.1 },
  { code: "WI", minLon: -92.9, maxLon: -86.8, minLat: 42.5, maxLat: 47.1 },
  { code: "IL", minLon: -91.6, maxLon: -87.5, minLat: 37, maxLat: 42.5 },
  { code: "MS", minLon: -91.7, maxLon: -88.1, minLat: 30.1, maxLat: 35.1 },
  { code: "MI", minLon: -90.5, maxLon: -82.1, minLat: 41.7, maxLat: 47.6 },
  { code: "IN", minLon: -88.1, maxLon: -84.7, minLat: 37.8, maxLat: 41.8 },
  { code: "KY", minLon: -89.6, maxLon: -81.9, minLat: 36.5, maxLat: 39.2 },
  { code: "TN", minLon: -90.4, maxLon: -81.6, minLat: 34.9, maxLat: 36.7 },
  { code: "AL", minLon: -88.5, maxLon: -84.9, minLat: 30.2, maxLat: 35.1 },
  { code: "OH", minLon: -84.9, maxLon: -80.5, minLat: 38.4, maxLat: 42.1 },
  { code: "WV", minLon: -82.7, maxLon: -77.7, minLat: 37.2, maxLat: 40.7 },
  { code: "VA", minLon: -83.7, maxLon: -75.2, minLat: 36.5, maxLat: 39.5 },
  { code: "NC", minLon: -84.4, maxLon: -75.4, minLat: 33.8, maxLat: 36.6 },
  { code: "SC", minLon: -83.4, maxLon: -78.5, minLat: 32, maxLat: 35.3 },
  { code: "GA", minLon: -85.7, maxLon: -80.8, minLat: 30.4, maxLat: 35.1 },
  { code: "FL", minLon: -87.8, maxLon: -80, minLat: 24.5, maxLat: 31.1 },
  { code: "PA", minLon: -80.6, maxLon: -74.7, minLat: 39.7, maxLat: 42.3 },
  { code: "NY", minLon: -79.8, maxLon: -71.8, minLat: 40.5, maxLat: 45.1 },
  { code: "VT", minLon: -73.5, maxLon: -71.4, minLat: 42.7, maxLat: 45.1 },
  { code: "NH", minLon: -72.6, maxLon: -70.6, minLat: 42.7, maxLat: 45.3 },
  { code: "ME", minLon: -71.1, maxLon: -66.9, minLat: 43.1, maxLat: 47.5 },
  { code: "MA", minLon: -73.5, maxLon: -69.9, minLat: 41.2, maxLat: 42.9 },
  { code: "RI", minLon: -71.9, maxLon: -71.1, minLat: 41.1, maxLat: 42.1 },
  { code: "CT", minLon: -73.8, maxLon: -71.8, minLat: 40.9, maxLat: 42.1 },
  { code: "NJ", minLon: -75.6, maxLon: -73.9, minLat: 38.9, maxLat: 41.4 },
  { code: "DE", minLon: -75.8, maxLon: -75, minLat: 38.4, maxLat: 39.9 },
  { code: "MD", minLon: -79.5, maxLon: -75, minLat: 37.9, maxLat: 39.8 },
  { code: "AK", minLon: -125, maxLon: -116, minLat: 25, maxLat: 30 },
  { code: "HI", minLon: -114, maxLon: -108, minLat: 25, maxLat: 29 },
];

function stateMapRect(state: StateBox): { x: number; y: number; width: number; height: number } {
  const northwest = projectMapPoint(state.minLon, state.maxLat);
  const southeast = projectMapPoint(state.maxLon, state.minLat);
  return {
    x: Math.min(northwest.x, southeast.x),
    y: Math.min(northwest.y, southeast.y),
    width: Math.max(Math.abs(southeast.x - northwest.x), 16),
    height: Math.max(Math.abs(southeast.y - northwest.y), 14),
  };
}

function projectMapPoint(longitude: number, latitude: number): { x: number; y: number } {
  const x = 42 + ((longitude + 125) / 59) * 850;
  const y = 44 + ((49.5 - latitude) / 25) * 450;
  return {
    x: Math.max(28, Math.min(928, x)),
    y: Math.max(28, Math.min(532, y)),
  };
}


async function fetchAllSourceUpdateOperations(): Promise<Operation[]> {
  const pageLimit = 500;
  const operations: Operation[] = [];
  let offset = 0;
  for (;;) {
    const page = await fetchOperations({ limit: pageLimit, offset, operationType: "source_update" });
    operations.push(...page.operations);
    if (!page.has_more || page.operations.length === 0) break;
    offset += page.operations.length;
  }
  return operations;
}


function buildChangeOrderOptions(
  changeOrders: ChangeOrderRecord[],
  sourceUpdateOperations: Operation[],
): Array<{ key: string; number: number; label: string }> {
  if (sourceUpdateOperations.length) {
    const groups = operationChangeOrderGroups(sourceUpdateOperations);
    return [...groups.entries()]
      .sort((left, right) => left[1].number - right[1].number)
      .map(([key, group]) => ({ key, number: group.number, label: group.label }));
  }
  if (changeOrders.length) {
    return [...changeOrders]
      .sort((left, right) => left.change_order_number - right.change_order_number)
      .map((order) => ({
        key: order.uid,
        number: order.change_order_number,
        label: `#${order.change_order_number}${order.title ? ` ${order.title}` : ""}`,
      }));
  }
  return [];
}

function buildChangeOrderCabinetStats(
  changeOrders: ChangeOrderRecord[],
  sourceUpdateOperations: Operation[],
  selectedChangeOrderNumbers: number[],
): Map<string, ChangeOrderCabinetStats> {
  if (sourceUpdateOperations.length) return buildChangeOrderCabinetStatsFromOperations(sourceUpdateOperations, selectedChangeOrderNumbers);
  return buildChangeOrderCabinetStatsFromOrders(changeOrders, selectedChangeOrderNumbers);
}

function buildChangeOrderCabinetStatsFromOrders(
  changeOrders: ChangeOrderRecord[],
  selectedChangeOrderNumbers: number[],
): Map<string, ChangeOrderCabinetStats> {
  const selectedNumbers = new Set(selectedChangeOrderNumbers);
  const statsByCabinet = new Map<string, ChangeOrderCabinetStats>();
  const includedOrders = selectedNumbers.size
    ? changeOrders.filter((order) => selectedNumbers.has(order.change_order_number))
    : changeOrders;

  for (const order of includedOrders) {
    for (const item of order.items) {
      const cabinetUids = cabinetUidsForDefinitions(item.before_definition, item.after_definition);
      if (!cabinetUids.size) continue;
      const bucket = changeBucketForIntent(item.intent);
      for (const cabinetUid of cabinetUids) {
        const stats = statsByCabinet.get(cabinetUid) ?? emptyChangeOrderStats();
        stats.total += 1;
        if (item.status === "complete") stats.completed += 1;
        stats[bucket] += 1;
        statsByCabinet.set(cabinetUid, stats);
      }
    }
  }

  return statsByCabinet;
}

function buildChangeOrderCabinetStatsFromOperations(
  operations: Operation[],
  selectedChangeOrderNumbers: number[],
): Map<string, ChangeOrderCabinetStats> {
  const selectedNumbers = new Set(selectedChangeOrderNumbers);
  const groups = operationChangeOrderGroups(operations);
  const latestOperationIds = latestSourceUpdateOperationIds(operations);
  const statsByCabinet = new Map<string, ChangeOrderCabinetStats>();
  for (const operation of operations) {
    const group = groups.get(operationChangeOrderKey(operation));
    if (!group || (selectedNumbers.size && !selectedNumbers.has(group.number))) continue;
    const cabinetUids = cabinetUidsForOperation(operation);
    if (!cabinetUids.size) continue;
    const bucket = changeBucketForOperation(operation, latestOperationIds);
    for (const cabinetUid of cabinetUids) {
      const stats = statsByCabinet.get(cabinetUid) ?? emptyChangeOrderStats();
      stats.total += 1;
      stats.completed += 1;
      stats[bucket] += 1;
      statsByCabinet.set(cabinetUid, stats);
    }
  }
  return statsByCabinet;
}

function latestSourceUpdateOperationIds(operations: Operation[]): Map<string, number> {
  const latest = new Map<string, number>();
  for (const operation of operations) {
    latest.set(operation.entityId, Math.max(latest.get(operation.entityId) ?? 0, operation.opId));
  }
  return latest;
}

function operationChangeOrderGroups(operations: Operation[]): Map<string, { number: number; label: string }> {
  const keys = [...new Set(operations.map(operationChangeOrderKey))].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  return new Map(
    keys.map((key, index) => {
      const parsed = numericToken(key);
      const number = parsed ?? index + 1;
      return [key, { number, label: parsed ? `#${parsed}` : key }];
    }),
  );
}

function operationChangeOrderKey(operation: Operation): string {
  return operation.sourceUid || operation.sourceOperator || operation.operationGroupUid || "Change Order";
}

function numericToken(value: string): number | null {
  const match = value.match(/\d+/);
  return match ? Number(match[0]) : null;
}

function cabinetUidsForDefinitions(...definitions: Array<Record<string, unknown>>): Set<string> {
  const cabinetUids = new Set<string>();
  for (const definition of definitions) {
    for (const key of ["a_port_uid", "z_port_uid"]) {
      const cabinetUid = cabinetUidFromPortUid(definition[key]);
      if (cabinetUid) cabinetUids.add(cabinetUid);
    }
  }
  return cabinetUids;
}

function cabinetUidsForOperation(operation: Operation): Set<string> {
  return cabinetUidsForDefinitions(...operationRecordPayloads(operation.before), ...operationRecordPayloads(operation.after));
}

function operationRecordPayloads(payload: Record<string, unknown>): Array<Record<string, unknown>> {
  const records: Array<Record<string, unknown>> = [];
  const oldRecord = payload.old_record;
  const newRecord = payload.new_record;
  if (isRecord(oldRecord)) records.push(oldRecord);
  if (isRecord(newRecord)) records.push(newRecord);
  if (!records.length) records.push(payload);
  return records;
}

function addDataHallBadgeCounts(
  badges: Map<string, DataHallBadgeCounts>,
  cabinetUids: Set<string>,
  field: keyof DataHallBadgeCounts,
) {
  for (const cabinetUid of cabinetUids) {
    const hall = cabinetUid.split(":")[0]?.toUpperCase();
    if (!hall) continue;
    const current = badges.get(hall) ?? { count: 0, added: 0, removed: 0 };
    current[field] += 1;
    badges.set(hall, current);
  }
}

function buildGroupCabinetNeighborCounts(
  cableDetails: CableDetailResponse[],
  sourceCabinetUids: Set<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const seenCableUids = new Set<string>();
  for (const cable of cableDetails.flatMap((response) => response.cables)) {
    if (seenCableUids.has(cable.uid)) continue;
    seenCableUids.add(cable.uid);
    const aCabinetUid = cabinetUidFromPortUid(cable.a_port_uid);
    const zCabinetUid = cabinetUidFromPortUid(cable.z_port_uid);
    if (!aCabinetUid || !zCabinetUid || aCabinetUid === zCabinetUid) continue;
    const aIsSource = sourceCabinetUids.has(aCabinetUid);
    const zIsSource = sourceCabinetUids.has(zCabinetUid);
    if (aIsSource && !zIsSource) counts.set(zCabinetUid, (counts.get(zCabinetUid) ?? 0) + 1);
    if (zIsSource && !aIsSource) counts.set(aCabinetUid, (counts.get(aCabinetUid) ?? 0) + 1);
  }
  return counts;
}

function buildDetailNeighborCounts(
  details: CabinetConnectionSummaryResponse[],
  sourceCabinetUids: Set<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const detail of details) {
    if (!sourceCabinetUids.has(detail.cabinet_uid)) continue;
    for (const connection of detail.connections) {
      if (sourceCabinetUids.has(connection.target_cabinet_uid)) continue;
      counts.set(connection.target_cabinet_uid, (counts.get(connection.target_cabinet_uid) ?? 0) + 1);
    }
  }
  return counts;
}

function cabinetUidFromPortUid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value.split(":");
  if (parts.length < 2) return null;
  return `${parts[0].toUpperCase()}:${parts[1].padStart(3, "0")}`;
}

function changeBucketForOperation(operation: Operation, latestOperationIds: Map<string, number>): "added" | "changed" | "removed" | "replaced" {
  const latestId = latestOperationIds.get(operation.entityId);
  if (latestId !== undefined && latestId > operation.opId) return "replaced";
  const changeType = String(operation.after.change_type ?? "").toLowerCase();
  if (changeType === "added") return "added";
  if (changeType === "removed") return "removed";
  return "changed";
}

function changeBucketForIntent(intent: string): "added" | "changed" | "removed" | "replaced" {
  if (intent === "add_cable") return "added";
  if (intent === "remove_cable" || intent === "retire_cable") return "removed";
  return "changed";
}

function emptyChangeOrderStats(): ChangeOrderCabinetStats {
  return { completed: 0, total: 0, added: 0, changed: 0, removed: 0, replaced: 0 };
}
function mergeCabinetCableDetails(
  sourceCabinetUid: string,
  targetCabinetUid: string,
  responses: CableDetailResponse[],
): CabinetCableDetailResponse {
  const cables = uniqueCables(responses.flatMap((response) => response.cables));
  const totalCables = responses.reduce((total, response) => total + (cableDetailTotal(response) ?? response.cables.length), 0);
  return {
    source_cabinet_uid: sourceCabinetUid,
    target_cabinet_uid: targetCabinetUid,
    cables,
    total_cables: totalCables,
    offset: 0,
    limit: cables.length,
    has_more: responses.some(hasMoreCables),
  };
}

function mergeGroupCableDetails(
  sourceLabel: string,
  responses: CableDetailResponse[],
): CabinetCableDetailResponse {
  const cables = uniqueCables(responses.flatMap((response) => response.cables));
  const totalCables = responses.reduce((total, response) => total + (cableDetailTotal(response) ?? response.cables.length), 0);
  return {
    source_cabinet_uid: sourceLabel,
    target_cabinet_uid: "Group cables",
    cables,
    total_cables: totalCables,
    offset: 0,
    limit: cables.length,
    has_more: responses.some(hasMoreCables),
  };
}

function cableDetailTotal(response: CableDetailResponse): number | null {
  return "total_cables" in response && typeof response.total_cables === "number" ? response.total_cables : null;
}

function hasMoreCables(response: CableDetailResponse): boolean {
  return "has_more" in response && Boolean(response.has_more);
}

function mergeDeviceCableDetails(
  sourceDeviceUid: string,
  targetDeviceUid: string,
  responses: CableDetailResponse[],
): CableDetailResponse {
  return {
    source_device_uid: sourceDeviceUid,
    target_device_uid: targetDeviceUid,
    cables: uniqueCables(responses.flatMap((response) => response.cables)),
  };
}

function uniqueCables(cables: CabinetCableDetail[]): CabinetCableDetail[] {
  const byUid = new Map<string, CabinetCableDetail>();
  for (const cable of cables) {
    byUid.set(cable.uid, cable);
  }
  return [...byUid.values()];
}

const OPERATION_PAGE_SIZES = [25, 50, 100, 250];

function OperationDebugView({ initialOperationList }: { initialOperationList: OperationListResponse | null }) {
  const [operationList, setOperationList] = useState<OperationListResponse | null>(initialOperationList);
  const [isLoading, setIsLoading] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const [offset, setOffset] = useState(0);
  const [operationType, setOperationType] = useState("");
  const [userUid, setUserUid] = useState("");
  const [changeOrderKey, setChangeOrderKey] = useState("");
  const [timeRange, setTimeRange] = useState<{ min: number; max: number } | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const minTimestamp = timestampMs(operationList?.min_timestamp);
  const maxTimestamp = timestampMs(operationList?.max_timestamp);
  const activeTimeRange =
    minTimestamp != null && maxTimestamp != null
      ? timeRange ?? { min: minTimestamp, max: maxTimestamp }
      : null;
  const operations = [...(operationList?.operations ?? [])].reverse();
  const total = operationList?.total ?? operations.length;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + pageSize, total);
  const canPageBack = offset > 0;
  const canPageForward = offset + pageSize < total;

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setLocalError(null);
    fetchOperations({
      limit: pageSize,
      offset,
      operationType,
      userUid,
      changeOrderKey,
      startTime: timeRange ? new Date(timeRange.min).toISOString() : null,
      endTime: timeRange ? new Date(timeRange.max + 999).toISOString() : null,
    })
      .then((operations) => {
        if (!cancelled) setOperationList(operations);
      })
      .catch((requestError: Error) => {
        if (!cancelled) setLocalError(requestError.message);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [changeOrderKey, offset, operationType, pageSize, refreshCount, timeRange?.max, timeRange?.min, userUid]);

  function resetFilters() {
    setOffset(0);
    setOperationType("");
    setUserUid("");
    setChangeOrderKey("");
    setTimeRange(null);
  }

  function updateOperationType(value: string) {
    setOffset(0);
    setOperationType(value);
  }

  function updateUserUid(value: string) {
    setOffset(0);
    setUserUid(value);
  }

  function updateChangeOrderKey(value: string) {
    setOffset(0);
    setChangeOrderKey(value);
  }

  function updatePageSize(value: number) {
    setOffset(0);
    setPageSize(value);
  }

  function updateTimeMin(value: number) {
    if (!activeTimeRange) return;
    setOffset(0);
    setTimeRange({ min: Math.min(value, activeTimeRange.max), max: activeTimeRange.max });
  }

  function updateTimeMax(value: number) {
    if (!activeTimeRange) return;
    setOffset(0);
    setTimeRange({ min: activeTimeRange.min, max: Math.max(value, activeTimeRange.min) });
  }

  return (
    <section className="operations-pane">
      <div className="pane-header">
        <div>
          <span className="eyebrow">History</span>
          <h2>Operation Log</h2>
        </div>
        <div className="table-pagination-controls">
          <span>{operationList ? `Version ${operationList.version}` : "Loading"}</span>
          <button type="button" onClick={() => setRefreshCount((current) => current + 1)}>
            Refresh
          </button>
        </div>
      </div>
      <div className="operation-log-filters">
        <div className="operation-time-filter">
          <div className="range-filter-labels">
            <span>{activeTimeRange ? formatDateTime(activeTimeRange.min) : "Start"}</span>
            <span>{activeTimeRange ? formatDateTime(activeTimeRange.max) : "End"}</span>
          </div>
          <div className="range-slider">
            <div className="range-slider-rail">
              <div className="range-slider-track" />
              {activeTimeRange && minTimestamp != null && maxTimestamp != null ? (
                <div
                  className="range-slider-active"
                  style={rangeActiveStyle(activeTimeRange, minTimestamp, maxTimestamp)}
                />
              ) : null}
            </div>
            <input
              aria-label="Operation start time"
              disabled={!activeTimeRange}
              max={maxTimestamp ?? 0}
              min={minTimestamp ?? 0}
              onChange={(event) => updateTimeMin(Number(event.target.value))}
              step={60_000}
              type="range"
              value={activeTimeRange?.min ?? 0}
            />
            <input
              aria-label="Operation end time"
              disabled={!activeTimeRange}
              max={maxTimestamp ?? 0}
              min={minTimestamp ?? 0}
              onChange={(event) => updateTimeMax(Number(event.target.value))}
              step={60_000}
              type="range"
              value={activeTimeRange?.max ?? 0}
            />
          </div>
        </div>
        <label>
          <span>Type</span>
          <select value={operationType} onChange={(event) => updateOperationType(event.target.value)}>
            <option value="">All</option>
            {(operationList?.operation_types ?? []).map((type) => (
              <option key={type} value={type}>
                {operationTypeLabel(type)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>User</span>
          <select value={userUid} onChange={(event) => updateUserUid(event.target.value)}>
            <option value="">All</option>
            {(operationList?.user_uids ?? []).map((uid) => (
              <option key={uid} value={uid}>
                {uid}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>CO</span>
          <select value={changeOrderKey} onChange={(event) => updateChangeOrderKey(event.target.value)}>
            <option value="">All</option>
            {(operationList?.change_order_keys ?? []).map((key) => (
              <option key={key} value={key}>
                {changeOrderKeyLabel(key)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={resetFilters}>
          Reset
        </button>
      </div>
      <div className="table-pagination operation-pagination">
        <span className="table-pagination-range">
          {isLoading ? "Loading" : `${rangeStart}-${rangeEnd} of ${total}`}
        </span>
        <div className="table-pagination-controls">
          <button disabled={!canPageBack || isLoading} onClick={() => setOffset(0)} type="button">
            First
          </button>
          <button disabled={!canPageBack || isLoading} onClick={() => setOffset(Math.max(0, offset - pageSize))} type="button">
            Previous
          </button>
          <button disabled={!canPageForward || isLoading} onClick={() => setOffset(offset + pageSize)} type="button">
            Next
          </button>
          <label>
            <span>Rows</span>
            <select value={pageSize} onChange={(event) => updatePageSize(Number(event.target.value))}>
              {OPERATION_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {localError ? <div className="error-banner">{localError}</div> : null}
      <div className="validation-table-scroll operations-table-scroll">
        <table className="validation-table operations-table">
          <thead>
            <tr>
              <th>opId</th>
              <th>Type</th>
              <th>Entity</th>
              <th>Source</th>
              <th>Operator</th>
              <th>Timestamp</th>
              <th>User</th>
              <th>Before</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody>
            {operations.map((operation) => (
              <tr key={operation.opId}>
                <td>{operation.opId}</td>
                <td>{operationTypeLabel(operation.type)}</td>
                <td>{`${operation.entityType}:${operation.entityId}`}</td>
                <td>{operation.sourceType ?? ""}</td>
                <td>{operation.sourceOperator ?? ""}</td>
                <td>{operation.timestamp}</td>
                <td>{operation.userUid ? `${operation.userUid}${operation.userRole ? ` (${operation.userRole})` : ""}` : ""}</td>
                <td>
                  <code>{JSON.stringify(operation.before)}</code>
                </td>
                <td>
                  <code>{JSON.stringify(operation.after)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!operations.length ? <div className="empty-table-space">{isLoading ? "Loading operations." : "No logged operations."}</div> : null}
      </div>
    </section>
  );
}

function timestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDateTime(value: number): string {
  return new Date(value).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function rangeActiveStyle(range: { min: number; max: number }, sourceMin: number, sourceMax: number) {
  const span = Math.max(sourceMax - sourceMin, 1);
  return {
    left: `${((range.min - sourceMin) / span) * 100}%`,
    right: `${100 - ((range.max - sourceMin) / span) * 100}%`,
  };
}


function changeOrderKeyLabel(key: string): string {
  const match = key.match(/\d+/);
  return match ? `#${Number(match[0])}` : key;
}
function operationTypeLabel(type: string): string {
  return type === "source_update" ? "Change Order" : type;
}


function parseDeviceUid(value: string) {
  const parts = value.toUpperCase().split(":");
  if (parts.length < 3) return null;
  const rackUnit = Number.parseInt(parts[2], 10);
  if (Number.isNaN(rackUnit)) return null;
  const cabinetUid = `${parts[0]}:${parts[1]}`;
  return {
    cabinetUid,
    dataHall: parts[0],
    deviceUid: `${cabinetUid}:${rackUnit}`,
    rackUnit,
  };
}

function operationRequestForValues(operation: Operation, values: Record<string, unknown>): Promise<OperationResponse> | null {
  if (operation.entityType === "cabinet") {
    const lifecycleStatus = asString(values.lifecycle_status);
    return lifecycleStatus ? updateCabinetStatus(operation.entityId, lifecycleStatus) : null;
  }

  if (operation.entityType === "device") {
    const lifecycleStatus = asString(values.lifecycle_status);
    return lifecycleStatus ? updateDeviceStatus(operation.entityId, lifecycleStatus) : null;
  }

  if (operation.entityType === "cable") {
    const payload: UpdateCablePayload = {};
    if ("status" in values && (typeof values.status === "string" || values.status === null)) {
      payload.status = values.status ?? undefined;
    }
    if ("progress" in values && isRecord(values.progress)) {
      payload.progress = Object.fromEntries(
        Object.entries(values.progress).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
    }
    if ("current_phase" in values && isRecord(values.current_phase) && typeof values.current_phase.name === "string") {
      payload.current_phase = values.current_phase as UpdateCablePayload["current_phase"];
    }
    if ("length_used_meters" in values && (typeof values.length_used_meters === "number" || values.length_used_meters === null)) {
      payload.length_used_meters = values.length_used_meters;
    }
    if ("length_meters" in values && (typeof values.length_meters === "number" || values.length_meters === null)) {
      payload.length_meters = values.length_meters;
    }
    if ("note" in values && (typeof values.note === "string" || values.note === null)) {
      payload.note = values.note;
    }
    return Object.keys(payload).length ? updateCable(operation.entityId, payload) : null;
  }

  return null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isMultiGesture(gesture: SelectionGesture, selectionMode: SelectionMode): boolean {
  return selectionMode === "multi" || gesture.shiftKey;
}

function isRemoveGesture(gesture: SelectionGesture, selectionMode: SelectionMode): boolean {
  return selectionMode === "remove" || gesture.ctrlKey || gesture.metaKey;
}

