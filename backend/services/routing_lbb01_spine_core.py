"""LBB01 DH1 Spine-to-Core drawing transcription, independent of generated graph IDs."""

from dataclasses import dataclass

SCHEMATIC_EDITOR = 'lbb01-spine-core-schematic'


@dataclass(frozen=True)
class DrawnRoute:
    family: str
    passage: str
    passage_tier: int | None
    core_row: int
    spine_row: int
    spine_tiers: tuple[int, ...] = ()
    core_tier: int | None = None

    def metadata(self):
        return dict(family=self.family, passage=self.passage, passage_tier=self.passage_tier,
                    zone='OUTER' if self.family in ('A', 'C') else 'INNER',
                    spine_row_tiers=list(self.spine_tiers), core_row=self.core_row, spine_row=self.spine_row,
                    core_row_tier=self.core_tier)


# Row starts refer to the eight active rack numbers shown, e.g. 382 through 389.
# Photos 2–3 name the incoming passage trays and, on the DH3 end, local branch tiers.
# Photo 1 gives the onward passage sides, with no passage-tier callout.
DRAWN_ROUTES = (
    DrawnRoute('A', 'SOUTH', 2, 62, 382, (3,)),
    DrawnRoute('A', 'SOUTH', 2, 62, 392, (3,)),
    DrawnRoute('A', 'SOUTH', 1, 1022, 382, (2, 3)),
    DrawnRoute('A', 'SOUTH', 1, 1022, 392, (1, 2)),
    DrawnRoute('C', 'NORTH', 2, 1042, 1182, (3,), core_tier=3),
    DrawnRoute('C', 'NORTH', 2, 1042, 1192, (3,), core_tier=3),
    DrawnRoute('C', 'NORTH', 1, 82, 1182, (2, 3), core_tier=3),
    DrawnRoute('C', 'NORTH', 1, 82, 1192, (1, 2), core_tier=3),
    DrawnRoute('A', 'SOUTH', None, 702, 382),
    DrawnRoute('A', 'SOUTH', None, 702, 392),
    DrawnRoute('B', 'SOUTH', None, 712, 402),
    DrawnRoute('B', 'SOUTH', None, 712, 412),
    DrawnRoute('C', 'NORTH', None, 722, 1182),
    DrawnRoute('C', 'NORTH', None, 722, 1192),
    DrawnRoute('D', 'NORTH', None, 732, 1202),
    DrawnRoute('D', 'NORTH', None, 732, 1212),
)
ROUTES_BY_ROWS = {tuple(sorted((r.core_row, r.spine_row))): r for r in DRAWN_ROUTES}


def is_lbb01_hall(layout):
    return layout.get('physical_hall_code') == 'DH1' and layout.get('room_uid') in ('LBB01:A:DH1', 'LBB01:A:DH1-1')


def drawn_route(layout, a, b, cable_type, phases):
    if not is_lbb01_hall(layout) or cable_type != 'MPO12-SMF' or phases != {'RoCE'}:
        return None
    if {c['category'].upper().split('-RO-', 1)[0] for c in (a, b) if '-RO-' in c['category'].upper()} != {'T1', 'T2'}:
        return None
    racks = sorted(int(c['cabinet_id']) for c in (a, b))
    if any(not 2 <= rack % 10 <= 9 for rack in racks):
        return None
    return ROUTES_BY_ROWS.get(tuple(rack - rack % 10 + 2 for rack in racks))


def plan_drawn_route(planner, bands, a, b, a_rack, design):
    """Use the drawn passage tier and explicit openings. Stop at unresolved legs."""
    if design.passage_tier is None:
        return None, 'S-C drawing gives the DH3–DH5 passage side, but no tray or row landing tier.'
    if design.passage_tier == 1 and design.core_tier is None:
        return None, 'S-C lower-tray route needs the drawn cross-hall takeoff and confirmed DH3 tier handoffs.'

    outer = next((band for band in bands.values() if band['code'] == design.passage), None)
    if not outer or a not in planner.attachments or b not in planner.attachments:
        return None, 'S-C drawing endpoints or passage are missing from the enabled layout.'
    y = outer['center_in']
    core_tier = design.core_tier or design.passage_tier
    core_uid = a if design.core_row <= a_rack <= design.core_row + 7 else b
    if core_uid == b:
        endpoint_tiers = design.spine_tiers[0], core_tier
    else:
        endpoint_tiers = core_tier, design.spine_tiers[0]
    # An unlabeled Core branch retains its same-level schematic takeoff.
    approaches = []
    for uid, tier in zip((a, b), endpoint_tiers):
        takeoff = planner.attachments[uid]
        x = takeoff['point'][0]
        station = x, y, design.passage_tier
        is_core = uid == core_uid
        lower_approach = design.passage_tier == 1 and design.core_tier is not None

        def allowed(edge):
            if lower_approach:
                if edge['source'][0] != x or edge['target'][0] != x:
                    return False
                if edge['edge_type'] == 'CROSS_ROUTE':
                    return (edge['tier'] == tier if is_core else edge['tier'] in range(1, tier + 1)) and (
                        is_core or edge['cross_route_uid'] == takeoff['cross_route_uid'])
                if edge['edge_type'] == 'VERTICAL':
                    return edge['source'][:2] == (x, y) if is_core else edge['upper_tier'] <= tier
                return False
            return (edge['edge_type'] == 'CROSS_ROUTE' and edge['cross_route_uid'] == takeoff['cross_route_uid'] and edge['tier'] == tier
                or edge['edge_type'] == 'VERTICAL' and edge['passage_code'] == design.passage and edge['source'][:2] == (x, y))

        approach = planner.shortest(planner.endpoint(uid, tier), station, allow_edge=allowed)
        if not approach:
            return None, 'S-C route requires enabled row branches and explicit openings onto the drawn passage tier.'
        approaches.append(approach)
    left, right = approaches
    left_end, right_end = [tuple(p[key] for key in ('x_in', 'y_in', 'tier')) for p in (left['points'][-1], right['points'][-1])]
    passage = planner.shortest(left_end, right_end, allow_edge=lambda edge:
        edge['edge_type'] == 'PASSAGE' and edge['passage_code'] == design.passage and edge['tier'] == design.passage_tier)
    if not passage:
        return None, 'S-C drawn passage is interrupted or disabled.'
    points = left['points'][:-1] + passage['points'] + list(reversed(right['points'][:-1]))
    ids = left['load_ids'] + passage['load_ids'] + list(reversed(right['load_ids']))
    return planner.result([(p['x_in'], p['y_in'], p['tier']) for p in points], ids, 'SCHEMATIC'), None


def section_profile(data, span, groups):
    """Qualitative drawing overlay. Routed counts only come from the selected span."""
    from backend.services.routing_cables import LC_CABLE_CLASSES

    if not is_lbb01_hall(data['layout']):
        return None
    side = next((b['code'] for b in data['bands'] if b['uid'] == span.get('passage_band_uid')), None)
    if side not in ('NORTH', 'SOUTH'):
        return None
    station_by_route = {r['cabinet_row_uid']: r['station_in'] for r in data['geometry']['cross_routes'] if r['cabinet_row_uid']}
    stations = {row['cabinet_number_start'] + 1: station_by_route[row['uid']] for row in data['geometry']['cabinet_rows']
                if row.get('cabinet_number_start') is not None and row['uid'] in station_by_route}
    families = set()
    for design in DRAWN_ROUTES:
        if design.passage != side or design.passage_tier != span['tier']:
            continue
        if design.core_row not in stations or design.spine_row not in stations:
            continue
        lo, hi = sorted((stations[design.core_row], stations[design.spine_row]))
        if max(lo, span['start_station_in']) < min(hi, span['end_station_in']):
            families.add(design.family)
    if not families:
        return None
    routed = {family: 0 for family in families}
    for group in groups:
        design = group.get('spine_core_design')
        if design and (group.get('route') or {}).get('method') == 'SCHEMATIC' and design['family'] in routed:
            routed[design['family']] += group['count']
    outer, inner = ('A', 'B') if side == 'SOUTH' else ('C', 'D')
    return dict(passage=side, tray='LOWER' if span['tier'] == 1 else 'UPPER', outer_family=outer, inner_family=inner,
                routed_by_family=routed,
                routed_spine_core_count=sum(routed.values()),
                lc_count=sum(g['count'] for g in groups if g.get('cable_class') in LC_CABLE_CLASSES),
                cat6_count=sum(g['count'] for g in groups if g.get('cable_class') in ('CAT6', 'CROSS_SECTION_CAT6')))
