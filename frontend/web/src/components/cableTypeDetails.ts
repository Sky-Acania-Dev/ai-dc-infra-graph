import type { CableDetailResponse } from "../types";

/** Keep the list and its count in the exact cable-type scope selected in the panel. */
export function filterCableDetailsByType(response: CableDetailResponse, cableType?: string): CableDetailResponse {
  if (cableType === undefined) return response;
  const cables = response.cables.filter(cable => cable.cable_type === cableType);
  return "source_cabinet_uid" in response
    ? { ...response, cables, total_cables: cables.length, offset: 0, limit: cables.length, has_more: false }
    : { ...response, cables };
}
