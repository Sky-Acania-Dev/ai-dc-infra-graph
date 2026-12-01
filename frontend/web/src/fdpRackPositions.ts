type CabinetPosition = {
  cabinet_id: string;
  source_row: number | null;
  source_col: number | null;
  category: string;
  rack_tag?: string | null;
  fdp_nearest_rack_id?: string | null;
};

export function fdpRackPositions<Cabinet extends CabinetPosition>(cabinets: Cabinet[]): Array<Cabinet & { vacatedRackId?: string }> {
  const key = (row: number | null, id: string) => `${row}:${id}`;
  const byPosition = new Map(cabinets.map(cabinet => [key(cabinet.source_row, cabinet.cabinet_id), cabinet]));
  const anchors = new Map<Cabinet, Cabinet>();
  const displaced = new Map<Cabinet, Cabinet>();
  for (const cabinet of cabinets) {
    if (!cabinet.rack_tag || !cabinet.fdp_nearest_rack_id || cabinet.source_col == null) continue;
    const anchor = byPosition.get(key(cabinet.source_row, cabinet.fdp_nearest_rack_id));
    if (!anchor || anchor === cabinet || anchor.category !== "N/A" || anchor.source_col == null || displaced.has(anchor)) continue;
    anchors.set(cabinet, anchor);
    displaced.set(anchor, cabinet);
  }
  return cabinets.map(cabinet => {
    const anchor = anchors.get(cabinet);
    if (anchor) return { ...cabinet, source_col: anchor.source_col };
    const fdp = displaced.get(cabinet);
    // Reuse the N/A tile at the vacated slot. Its label is a position, not an inventory ID.
    return fdp ? { ...cabinet, source_col: fdp.source_col, vacatedRackId: fdp.cabinet_id } : cabinet;
  });
}
