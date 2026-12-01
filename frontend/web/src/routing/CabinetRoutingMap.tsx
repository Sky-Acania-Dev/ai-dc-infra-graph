import type { OrderUnit } from "./bundleOrderTypes";
import { useOrderedUnitCables } from "./useOrderedUnitCables";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { SelectionGesture, SelectionMode } from "../App";
import { fetchCabinetLayout } from "../api";
import type { CabinetLayoutItem } from "../types";
import type { CableProgressSelection } from "../progress/progressData";
import type { CabinetGraphicPosition, CabinetGraphicSettings } from "../components/CabinetGraphics";
import { ConceptualRoutingMap } from "./ConceptualRoutingMap";
import { conceptualSegments, edgeSegment } from "./conceptualSegments";
import { RoutingOverview } from "./RoutingOverview";
import { PathwayInspector } from "./PathwayInspector";
import { TierVisibility } from "./TierVisibility";
import { SegmentCables } from "./SegmentCables";
import { useSegmentCableMembers } from "./useSegmentCableMembers";
import { segmentTierModel } from "./segmentTierModel";
import { useRoutingLayout, physicalHallCode } from "./useRoutingLayout";
import { useCableReview } from "./useCableReview";
import { CableReviewPanel } from "./CableReviewPanel";
import { RoutingCableTable } from "./RoutingCableTable";
import type { RoutingCableTableRequest } from "./routingCableDetails";
import { reviewGroupsForPart } from "./cableReviewProjection";
import type { Selection, Tier } from "./types";
import { useManualRouteEditor } from "./useManualRouteEditor";
import type { RoutingSummaryFilter, CableTypeFilter } from "./routingSummaryFilter";
import { filterSummaryGroups } from "./routingSummaryFilter";
import { cabinetRouteGroups, focusedRouteGroups } from "./rackPairRoutes";
import { sectionGroupCounts, type RoutingSectionGroupCounts } from "./sectionGroupCounts";
import { RoutingLoadStatus } from "./RoutingLoadStatus";
import { SectionCalloutHost } from "./sectionCalloutHost";
import "./routing.css";

type Props = {
  selectionMode: SelectionMode;
  project: string; building: string; hall: string; selected: Set<string>; connected: Set<string>;
  onSelectCabinet: (uid: string, gesture: SelectionGesture) => void;
  onPrefetchCabinet: (uid: string) => void; onClearSelection: () => void; onOpenRouting?: () => void;
  onViewProgress?: (selection: CableProgressSelection) => void;
  canManage: boolean; cabinets: CabinetLayoutItem[]; settings: CabinetGraphicSettings & { hotAisleGap: number };
  renderCabinets: (positions: CabinetGraphicPosition[], onSelect: (uid: string, gesture: SelectionGesture) => void) => ReactNode;
  inspectorHost: HTMLDivElement | null; pathwayInspectorHost: HTMLDivElement | null; onInspectorActiveChange: (active: boolean) => void;
  onPathwayInspectorActiveChange: (active: boolean) => void;
  tierHost: HTMLDivElement | null;
  onSectionGroupCountsChange: (counts: RoutingSectionGroupCounts | null) => void;
};
export function CabinetRoutingMap({ project, building, hall, selected, connected, selectionMode, onSelectCabinet, onPrefetchCabinet, onClearSelection, onOpenRouting, onViewProgress, canManage, cabinets, settings, renderCabinets, inspectorHost, pathwayInspectorHost, onInspectorActiveChange, onPathwayInspectorActiveChange, tierHost, onSectionGroupCountsChange }: Props) {
  const physicalHall = physicalHallCode(project, hall);
  const { data, graph, loading, busy, error, mutate } = useRoutingLayout(project, building, physicalHall);
  const [tiers, setTiers] = useState(new Set<Tier>([1, 2, 3]));
  const [calloutHost, setCalloutHost] = useState<HTMLDivElement | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [segmentId, setSegmentId] = useState<string | null>(null);
  const [attachmentUid, setAttachmentUid] = useState<string | null>(null);
  const [selectedCableId, setSelectedCableId] = useState<string | null>(null);
  const [cableTable, setCableTable] = useState<RoutingCableTableRequest | null>(null);
  const [selectedPlacementUid, setSelectedPlacementUid] = useState<string | null>(null);
  const [selectedOrderUnit,setSelectedOrderUnit]=useState<OrderUnit|null>(null);
  const orderedUnit=useOrderedUnitCables(data?.layout.uid,selectedOrderUnit);
  useEffect(()=>{setCableTable(null);setSelectedCableId(null);},[selectedOrderUnit?.unit_uid]);
  const [junctionGroupUid,setJunctionGroupUid]=useState<string|null>(null);
  const [realReview, setRealReview] = useState(project === "LBB01" && physicalHall === "DH1");
  const [focusedPairKey, setFocusedPairKey] = useState<string | null>(null);
  const [reviewInspectorOpen, setReviewInspectorOpen] = useState(true);
  const [summaryFilter, setSummaryFilter] = useState<RoutingSummaryFilter | null>(null);
  const [cableTypeFilter, setCableTypeFilter] = useState<CableTypeFilter | null>(null);
  const reviewState = useCableReview(data, realReview && project === "LBB01" && physicalHall === "DH1", "hall");
  const review = reviewState.data;
  useEffect(()=>{setRealReview(project === "LBB01" && physicalHall === "DH1");},[project,physicalHall]);
  const manual = useManualRouteEditor(data?.layout.uid, review, reviewState.replace, reviewState.reload, !reviewState.stale);
  useEffect(() => {if (manual.editing) setCableTable(null);}, [manual.editing]);
  const [inventory, setInventory] = useState<CabinetLayoutItem[]>([]);
  const [inventoryError, setInventoryError] = useState("");
  const sectionHalls = data?.geometry.sections.map(s => s.data_hall_id).filter((h): h is string => Boolean(h)).join("|") ?? "";
  useEffect(() => {
    const controller = new AbortController();
    setInventory([]); setInventoryError("");
    void Promise.all(sectionHalls.split("|").filter(Boolean).map(h => fetchCabinetLayout(h, controller.signal)))
      .then(rows => { if (!controller.signal.aborted) setInventory(rows.flat()); })
      .catch(reason => { if (!controller.signal.aborted) setInventoryError(String(reason)); });
    return () => controller.abort();
  }, [project, building, sectionHalls]);
  const inventoryByUid = useMemo(() => new Map([...inventory, ...cabinets].map(c => [c.cabinet_uid, c])), [inventory, cabinets]);
  const segments = useMemo(() => data ? conceptualSegments(data) : [], [data]);
  // DH1-1…DH1-5 share a layout: navigation changes the viewport, not inspection state.
  useEffect(() => { setSelection(null); setSegmentId(null); setAttachmentUid(null); setSelectedCableId(null); }, [project, building, physicalHall]);
  useEffect(() => {setFocusedPairKey(null); setSummaryFilter(null); setCableTypeFilter(null); setReviewInspectorOpen(true);}, [project, building, physicalHall, realReview]);
  const sectionUid = data?.geometry.sections.find(s => s.data_hall_id === hall)?.uid ?? "";
  const selectedEdge = selection?.kind === "edge" ? graph.edges.find(e => e.id === selection.uid) : undefined;
  const rackTrayUid = selectedEdge?.rack_tray_uid ?? null;
  const segment = segments.find(s => s.id === segmentId) ?? (data && selectedEdge ? edgeSegment(data, graph, selectedEdge) : null);
  const cableMembers = useSegmentCableMembers(data, segment);
  useEffect(() => { setSelectedPlacementUid(null);setJunctionGroupUid(null);setSelectedOrderUnit(null); }, [segmentId, attachmentUid, selection?.uid]);
  useEffect(() => { setCableTable(null); }, [project, building, physicalHall, segmentId, attachmentUid, selection?.uid, selectedPlacementUid, realReview]);
  const clearRouteSelection = () => { setSelectedOrderUnit(null); setSelectedPlacementUid(null); setJunctionGroupUid(null); setCableTable(null); setSelection(null); setSegmentId(null); setAttachmentUid(null); setSelectedCableId(null); setFocusedPairKey(null); };
  const clearPath = () => { clearRouteSelection(); setSummaryFilter(null); setReviewInspectorOpen(false); };
  const selectCabinetFilter = (uid:string, gesture:SelectionGesture) => {
    if(manual.editing || manual.busy)return;
    clearRouteSelection(); setReviewInspectorOpen(true); onSelectCabinet(uid,gesture);
  };
  const selectSummaryFilter = (next: RoutingSummaryFilter | null) => {
    if (manual.editing || manual.busy) return;
    clearPath(); onClearSelection(); manual.clearSelected();
    setSummaryFilter(next); setReviewInspectorOpen(true);
  };
  const selectCableTypeFilter = (next: CableTypeFilter | null) => {
    if (manual.editing || manual.busy) return;
    setCableTypeFilter(next); setCableTable(null); setSelectedCableId(null);
    manual.retainSelected(filterSummaryGroups(review?.groups ?? [],summaryFilter,next)); setReviewInspectorOpen(true);
  };
  const inspecting = Boolean(selection || segment || attachmentUid || (review && reviewInspectorOpen));
  useEffect(() => {
    onInspectorActiveChange(inspecting);
    return () => onInspectorActiveChange(false);
  }, [inspecting, onInspectorActiveChange]);
  const pathwayInspecting = Boolean(data) && (inspecting || selected.size === 0);
  useEffect(() => {
    onPathwayInspectorActiveChange(pathwayInspecting);
    return () => onPathwayInspectorActiveChange(false);
  }, [pathwayInspecting, onPathwayInspectorActiveChange]);
  const sectionModel = data && segment ? segmentTierModel(data, segment) : null;
  const selectedBundle = sectionModel?.blocks.find(b => b.uid === selectedPlacementUid);
  const selectedNode = selection?.kind === "node" ? graph.nodes.find(n=>n.id === selection.uid) : undefined;
  const reviewGroups = useMemo(()=>review ? cabinetRouteGroups(reviewGroupsForPart(review, segment?.id ?? rackTrayUid, null, attachmentUid, selectedNode),selected) : [], [review, segment?.id, rackTrayUid, attachmentUid, selectedNode,selected]);
  const unitGroupUids=useMemo(()=>{
    if(!selectedOrderUnit||!review)return null;
    const key=(a:string,b:string,t:string)=>JSON.stringify([...([a,b].sort()),t]);
    const pairs=new Set(orderedUnit.cables.filter(c=>c.source_cabinet_uid&&c.destination_cabinet_uid).map(c=>key(c.source_cabinet_uid!,c.destination_cabinet_uid!,c.cable_type)));
    return new Set(review.groups.filter(g=>pairs.has(key(g.source_cabinet_uid,g.destination_cabinet_uid,g.cable_type))).map(g=>g.uid));
  },[selectedOrderUnit,orderedUnit.cables,review]);
  const selectionGroupUids = useMemo(() => unitGroupUids??(review && (segment || rackTrayUid || selectedNode || attachmentUid) ? new Set(reviewGroups.map(g => g.uid)) : null), [review, segment?.id, rackTrayUid, selectedNode, attachmentUid, reviewGroups,unitGroupUids]);
  const highlightGroupUid = selectedCableId && cableTable?.groupUid ? cableTable.groupUid : review?.groups.find(g => g.cable_uids.includes(selectedCableId ?? ""))?.uid ?? null;
  const activeGroupUid = manual.editing ? manual.activeUid : junctionGroupUid??highlightGroupUid;
  const routeFocusActive = Boolean(activeGroupUid || focusedPairKey || selected.size || selectionGroupUids != null || summaryFilter || cableTypeFilter);
  const sectionCounts = useMemo(() => data && review && routeFocusActive ? {project,building,
    counts:sectionGroupCounts(data,focusedRouteGroups(review.groups,activeGroupUid,focusedPairKey,selected,selectionGroupUids,summaryFilter,cableTypeFilter))} : null,
    [data,review,routeFocusActive,project,building,activeGroupUid,focusedPairKey,selected,selectionGroupUids,summaryFilter,cableTypeFilter]);
  useEffect(() => {onSectionGroupCountsChange(sectionCounts);}, [sectionCounts,onSectionGroupCountsChange]);
  useEffect(() => () => onSectionGroupCountsChange(null), [onSectionGroupCountsChange]);
  const hasProgressSelection = Boolean(segment || rackTrayUid || selectedNode || attachmentUid);
  const progressLoading = manual.editing || manual.busy || (selectedOrderUnit
    ? orderedUnit.loading || Boolean(orderedUnit.error)
    : realReview ? reviewState.loading || reviewState.stale || !review
    : cableMembers.loading || Boolean(cableMembers.error));
  function viewSelectionProgress() {
    const title = selectedOrderUnit?.resolved_label ?? segment?.label
      ?? data?.rack_trays?.find(tray => tray.uid === rackTrayUid)?.label
      ?? selectedNode?.label ?? attachmentUid ?? hall;
    if (selectedOrderUnit) {
      onViewProgress?.({ title, cable_uids: orderedUnit.cables.map(cable => cable.uid) });
    } else if (review) {
      const groups = filterSummaryGroups(reviewGroups, summaryFilter, cableTypeFilter)
        .filter(group => !junctionGroupUid || group.uid === junctionGroupUid);
      onViewProgress?.({ title, rack_pairs: groups.map(group => ({
        source_cabinet_uid: group.source_cabinet_uid,
        destination_cabinet_uid: group.destination_cabinet_uid,
        cable_type: group.cable_type,
      })) });
    } else {
      onViewProgress?.({ title, cable_uids: cableMembers.cables.map(cable => cable.uid) });
    }
  }
  const inspector = data && inspecting ? <aside className="side-pane connections-pane routing-page routing-side routing-segment-inspector" aria-label="Routing segment cable details">
    <div className="routing-inspector-heading"><span className="eyebrow">{selected.size ? "Rack cable routes" : selection || segment || attachmentUid ? "Segment cables" : "Route cable summary"}</span><button disabled={manual.editing || manual.busy} onClick={clearPath}>Close routing details</button></div>
    {selectedOrderUnit?<SegmentCables inventoryCables={orderedUnit.cables} loading={orderedUnit.loading} error={orderedUnit.error} onViewCables={setCableTable} bundleFilter={{uid:selectedOrderUnit.unit_uid,label:selectedOrderUnit.resolved_label}} members={{[selectedOrderUnit.unit_uid]:orderedUnit.cables.map(c=>c.uid)}} onClearFilter={()=>setSelectedOrderUnit(null)}/>:review ? <CableReviewPanel key={JSON.stringify([review?.scope,segment?.id,attachmentUid,selectedNode?.x_in,selectedNode?.y_in,summaryFilter,cableTypeFilter,junctionGroupUid])} review={review} groupFilterUid={junctionGroupUid} groups={junctionGroupUid?reviewGroups.filter(g=>g.uid===junctionGroupUid):reviewGroups} focusedPairKey={focusedPairKey} onFocusPair={key=>{if (!manual.editing && !manual.busy) {setJunctionGroupUid(null); setFocusedPairKey(key); setSelectedCableId(null); setCableTable(null);}}} editor={manual} canManage={canManage && !reviewState.stale} summaryFilter={summaryFilter} onClearSummaryFilter={()=>selectSummaryFilter(null)} cableTypeFilter={cableTypeFilter} onClearCableTypeFilter={()=>selectCableTypeFilter(null)} selectedCabinetUids={selected} onClearRackFilter={()=>{setFocusedPairKey(null);onClearSelection();}}
      onViewCables={request => {if (!manual.editing) setCableTable(request);}} /> : (segment || attachmentUid) && <SegmentCables inventoryCables={cableMembers.cables} members={cableMembers.members} loading={cableMembers.loading} error={cableMembers.error}
      bundleFilter={selectedPlacementUid ? {uid: selectedPlacementUid, label: selectedBundle?.label ?? "Selected bundle"} : null}
      onClearFilter={() => setSelectedPlacementUid(null)} onViewCables={setCableTable} />}
    {!review && !segment && !attachmentUid && <p className="routing-notice">Select a route segment to inspect its cables. Pathway metadata is shown on the left.</p>}
  </aside> : null;
  const overview = <>
    {error && <p className="routing-error" role="alert">{error}</p>}
    {inventoryError && <p className="routing-error" role="alert">{inventoryError}</p>}
    {reviewState.loading && !review && <p role="status">Loading bundle routes and counts…</p>}
    {review && reviewState.stale && <p className="actual-review-notice routing-summary-status" role="status">Saved overview · {reviewState.loading ? "Checking current routes…" : "Current routes could not be verified."}</p>}
    {reviewState.error && <p className="routing-error" role="alert">{reviewState.error}</p>}
    {reviewState.error && <button onClick={reviewState.reload}>Retry cable loading</button>}
    {review && <RoutingOverview review={review} stale={reviewState.stale} savedAt={reviewState.savedAt} filter={summaryFilter} onFilterChange={selectSummaryFilter} disabled={manual.editing || manual.busy} cableTypeFilter={cableTypeFilter} onCableTypeFilterChange={selectCableTypeFilter} />}
    {project === "LBB01" && physicalHall === "DH1" && <label className="routing-cable-toggle"><input disabled={manual.editing || manual.busy} type="checkbox" checked={realReview} onChange={event => {clearPath(); setRealReview(event.target.checked);}} />Actual cable review</label>}
  </>;
  return <SectionCalloutHost.Provider value={calloutHost}><div ref={setCalloutHost} className="routing-page routing-integrated">
    {realReview && <RoutingLoadStatus layoutLoading={loading && !data} loading={reviewState.loading} hasRoutes={Boolean(review)} error={reviewState.error} onRetry={reviewState.reload} />}
    {tierHost && createPortal(<TierVisibility tiers={tiers} onChange={setTiers} />,tierHost)}
    {!data && error && <p role="alert" className="routing-error">{error}</p>}
    {loading && !data ? <p>Loading pathways…</p> : !data ? <div className="routing-empty"><p>No routing layout is available for this hall. The standard cabinet map remains available.</p>{onOpenRouting && <button onClick={onOpenRouting}>Open routing configuration</button>}</div> : <>
      {!graph.nodes.length && <p className="routing-notice">Pathway guides shown; tier assignments and openings await configuration.</p>}
      <ConceptualRoutingMap key={data.layout.uid} data={data} graph={graph} tiers={tiers} selection={selection} settings={settings}
        selectionMode={selectionMode} storageEditing={manual.storage.open}
        segments={segments} selectedSegmentId={segmentId ?? rackTrayUid}
        review={review} selectedReviewGroupUid={activeGroupUid} focusedReviewPairKey={focusedPairKey} selectionGroupUids={selectionGroupUids} summaryFilter={summaryFilter} cableTypeFilter={cableTypeFilter}
        manual={manual.editing ? {preview: manual.preview, segments: review?.planning_segments ?? [], append: manual.append, chooseSegments: manual.chooseSegments, disabled: manual.busy,
          required:manual.mode === "SHARED" ? manual.shared.required : undefined, batchPaths:manual.mode === "SHARED" ? Object.values(manual.shared.results).map(result=>result.path) : undefined} : null}
        onReviewAttachment={uid => {if (manual.editing || manual.busy) return; setReviewInspectorOpen(true); setSegmentId(null); setAttachmentUid(uid); setSelection(null); setSelectedCableId(null); setFocusedPairKey(null); onClearSelection();}}
        onSelectSegment={id => { if (manual.storage.open) {manual.storage.chooseSegment(id);return;} if (manual.editing || manual.busy) return; setReviewInspectorOpen(true); setSelection(null); setSegmentId(id); setAttachmentUid(null); setSelectedCableId(null); setFocusedPairKey(null); onClearSelection(); }}
        renderCabinets={tiles => renderCabinets(tiles.flatMap(t => {
          const cabinet = inventoryByUid.get(t.cabinet.cabinet_uid);
          return cabinet ? [{ cabinet, x: t.x, y: t.y, vacatedRackId: t.vacatedRackId }] : [];
        }), selectCabinetFilter)}
        initialSectionUid={sectionUid}
        onOverview={() => {if (!manual.editing && !manual.busy) {clearPath(); setCableTypeFilter(null); setReviewInspectorOpen(true); onClearSelection();}}}
        onSelect={next => { if (manual.storage.open) {if(next?.kind==="edge"){const edge=graph.edges.find(e=>e.id===next.uid);if(edge?.rack_tray_uid)manual.storage.chooseSegment(edge.rack_tray_uid);}return;} if (manual.editing || manual.busy) return; setSelection(next); setSegmentId(null); setAttachmentUid(null); setSelectedCableId(null); setFocusedPairKey(null); onClearSelection(); setReviewInspectorOpen(true); }}
        cabinetInteraction={{ selected, connected, onSelect: (cabinet, event) => selectCabinetFilter(cabinet.cabinet_uid,event), onPrefetch: onPrefetchCabinet }} />
      {cableTable && createPortal(<RoutingCableTable key={JSON.stringify([cableTable.source, cableTable.target, cableTable.cableType])} request={cableTable} selectedCableId={selectedCableId} onSelect={setSelectedCableId} onClose={() => {setCableTable(null); setSelectedCableId(null);}} />, document.body)}
      {inspectorHost && inspector && createPortal(inspector, inspectorHost)}
      {pathwayInspectorHost && data && pathwayInspecting && createPortal(<PathwayInspector data={data} graph={graph} selection={selection} segment={segment} selectedEdge={selectedEdge} overview={overview}
        onViewProgress={onViewProgress && hasProgressSelection ? viewSelectionProgress : undefined} progressLoading={progressLoading}
        attachmentUid={attachmentUid} canManage={canManage} busy={busy} mutate={mutate} onSelect={setSelection} onOpenRouting={onOpenRouting}
        selectedPlacementUid={selectedPlacementUid} reviewGroupCount={reviewGroups.length} reviewLoads={review?.loads} onSelectJunctionGroup={setJunctionGroupUid} onSelectCableUnit={setSelectedOrderUnit} onSelectPlacement={uid => { setSelectedOrderUnit(null); setSelectedPlacementUid(uid); setSelectedCableId(null); }} />, pathwayInspectorHost)}
    </>}
  </div></SectionCalloutHost.Provider>;
}
