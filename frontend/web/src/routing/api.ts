import type { ResolvedLayout, Resource, RoutingGraph, RoutingLayout, RoutePreview, PlacementSource, PlacementCables, CableReview, JunctionPreview } from "./types";
import { decodeCableReview, type IndexedReview } from "./reviewEncoding";
import type {ReviewMutationResult,ReviewMutationWire} from "./reviewChanges";
import type { BundleContents, OrderDraft, RackPair, SectionEnd, SectionOrder, SectionOrderRequest } from "./bundleOrderTypes";

const BASE = `${import.meta.env.VITE_API_BASE_URL ?? ""}/routing`;
const sectionRequest=(payload:SectionOrderRequest):SectionOrderRequest=>({...payload,span:Object.fromEntries(["passage_band_uid","cross_route_uid","start_station_in","end_station_in","from_passage_band_uid","to_passage_band_uid","tier"].map(k=>[k,payload.span[k as keyof typeof payload.span]])) as SectionOrderRequest["span"]});
async function request<T>(path: string, method = "GET", payload?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(BASE + path, { method, signal, headers: { "Content-Type": "application/json" }, body: payload ? JSON.stringify(payload) : undefined });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ detail: `Routing request failed (${response.status}).` }));
    const detail = Array.isArray(error.detail) ? error.detail.map((item: { msg: string }) => item.msg).join(" ") : error.detail;
    throw new Error(detail || `Routing request failed (${response.status}).`);
  }
  return response.status === 204 ? undefined as T : response.json();
}
export const routingApi = {
  list: (project: string, building: string, hall: string, signal?: AbortSignal) => request<RoutingLayout[]>(`/layouts?${new URLSearchParams({ project_uid: project, building_id: building, hall_code: hall })}`, "GET", undefined, signal),
  resolved: (uid: string, signal?: AbortSignal) => request<ResolvedLayout>(`/layouts/${uid}`, "GET", undefined, signal),
  graph: (uid: string, signal?: AbortSignal) => request<RoutingGraph>(`/layouts/${uid}/graph`, "GET", undefined, signal),
  junction: (uid:string,nodeId:string,actualGroups:boolean,signal?:AbortSignal) => request<JunctionPreview>(`/layouts/${uid}/junction-preview?${new URLSearchParams({node_id:nodeId,actual_groups:String(actualGroups)})}`,"GET",undefined,signal),
  draftJunction: (uid:string,nodeId:string,overrides:SectionOrderRequest[],signal?:AbortSignal) => request<JunctionPreview>(`/layouts/${uid}/junction-preview`,"POST",{node_id:nodeId,overrides},signal),
  sectionOrder: (uid:string,payload:SectionOrderRequest,signal?:AbortSignal) => request<SectionOrder>(`/layouts/${uid}/section-order/preview`,"POST",sectionRequest(payload),signal),
  saveSectionOrder: (uid:string,payload:SectionOrderRequest) => request<SectionOrder>(`/layouts/${uid}/section-order`,"PUT",sectionRequest(payload)),
  bundleContents: (uid:string,placement:string,end:SectionEnd,signal?:AbortSignal) => request<BundleContents>(`/layouts/${uid}/bundle-placements/${placement}/contents?section_end=${end}`,"GET",undefined,signal),
  saveBundleContents: (uid:string,placement:string,end:SectionEnd,payload:OrderDraft) => request<BundleContents>(`/layouts/${uid}/bundle-placements/${placement}/contents?section_end=${end}`,"PUT",payload),
  clearBundleContents: (uid:string,placement:string,end:SectionEnd,version:string) => request<void>(`/layouts/${uid}/bundle-placements/${placement}/contents?${new URLSearchParams({section_end:end,expected_version:version})}`,"DELETE"),
  unitCables: (uid:string,unit:object,signal?:AbortSignal) => request<{cables:import("./types").InventoryCable[];rack_pair?:RackPair|null}>(`/layouts/${uid}/unit-cables`,"POST",unit,signal),
  placementSources: (uid: string, signal?: AbortSignal) => request<PlacementSource[]>(`/layouts/${uid}/placement-sources`, "GET", undefined, signal),
  placementCables: (layout: string, uid: string, signal?: AbortSignal) => request<PlacementCables>(`/layouts/${layout}/bundle-placements/${uid}/cables`, "GET", undefined, signal),
  cableReview: async (layout: string, signal?: AbortSignal, scope = "pilot") => decodeCableReview(await request<CableReview | IndexedReview>(`/layouts/${layout}/cable-review?scope=${scope}`, "GET", undefined, signal)),
  manualBatch: async (layout: string, payload: {scope?: string; topology_revision: string; notes?: string; groups: Array<{group_uid: string; expected_version: string | null; segment_ids: string[]; start_tier: number; end_tier: number;maneuvers?:import('./types').RouteManeuver[]}>}, reset = false, baseReview?:CableReview):Promise<ReviewMutationResult> => {
    const options=payload.scope==='hall'&&baseReview?.review_revision?{response_mode:'changes',expected_review_revision:baseReview.review_revision}:{};
    const result = await request<ReviewMutationWire>(`/layouts/${layout}/manual-routes/${reset ? "reset" : "batch"}`, "POST", {...payload,...options});
    return result.review?{...result,review:decodeCableReview(result.review)}:result;
  },
  inventoryTestProfile: (layout: string) => request<{created_tier_count: number; created_opening_count: number; notes: string}>(`/layouts/${layout}/inventory-test-profile`, "POST"),
  storageBatch: async (layout:string,payload:import("./types").StorageBatch,baseReview?:CableReview):Promise<ReviewMutationResult> => {
    const options=payload.scope==='hall'&&baseReview?.review_revision?{response_mode:'changes',expected_review_revision:baseReview.review_revision}:{};
    const result=await request<ReviewMutationWire>(`/layouts/${layout}/cable-storage/batch`,"POST",{...payload,...options});
    return result.review?{...result,review:decodeCableReview(result.review)}:result;
  },
  testTiers: (layout: string) => request<{review: CableReview; created_tier_count: number}>(`/layouts/${layout}/manual-routes/test-tiers`, "POST"),
  initialize: (building: string) => request<ResolvedLayout>("/initialize-lbb01", "POST", { building_id: building }),
  save: (layout: string, resource: Resource | "layout", values: object, uid?: string, remove = false) =>
    request<unknown>(`/layouts/${layout}${resource === "layout" ? "" : `/${resource}${uid ? `/${uid}` : ""}`}`, remove ? "DELETE" : uid || resource === "layout" ? "PATCH" : "POST", remove ? undefined : values),
  preview: (uid: string, start: string, end: string) => request<RoutePreview>(`/layouts/${uid}/route-preview`, "POST", { start_node_id: start, end_node_id: end }),
};
