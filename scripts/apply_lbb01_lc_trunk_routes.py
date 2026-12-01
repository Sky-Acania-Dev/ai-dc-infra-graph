"""Preview or save the confirmed DH1-3 LC routes for the installed FDP design."""

import argparse
from collections import Counter
from dataclasses import dataclass
from uuid import uuid4

from sqlalchemy import select, text

from backend.persistence.postgresql.models import SourceImport
from backend.persistence.postgresql.routing_models import RoutingLayout, RoutingManualCableRoute
from backend.persistence.postgresql.session import session_factory
from backend.services import routing_configuration as config
from backend.services.routing_manual_paths import chain_legs, resolve_legs, validate_chain
from backend.services.routing_planning import ReviewPlanner
from scripts.activate_lbb01_fdp_design import LEG_ROWS
from scripts.import_lbb01_fdp_design import SOURCE_UID


@dataclass(frozen=True)
class RowRoute:
    first_active_rack: int
    drop_rack: int
    pods: str
    tray_landing_rack: int | None = None


ROW_ROUTES = (
    RowRoute(402, 410, 'EF'),
    RowRoute(412, 411, 'EF', 430),
    RowRoute(1202, 1201, 'GH'),
    RowRoute(1212, 1220, 'GH', 1221),
)
EDITOR = 'lbb01-lc-trunk-drawing'
TRAY_LENGTH_IN = 96


def installed_groups(session):
    """Use the activated switch-to-FDP cable records, preserving their inventory IDs."""
    source = session.get(SourceImport, SOURCE_UID)
    if not source or source.summary.get('status') != 'installed':
        raise ValueError('The installed LBB01 FDP design was not found.')
    routes = {str(rack): route for route in ROW_ROUTES
              for rack in range(route.first_active_rack, route.first_active_rack + 8)}
    groups = session.execute(text(LEG_ROWS + """
        SELECT p.cabinet_uid AS source, leg.rack_uid AS destination, rack.cabinet_id AS source_rack,
               upper(split_part(leg.fdp_label, '-', 3)) AS pod, c.cable_type, count(*) AS cable_count
        FROM legs leg
        JOIN ports p ON p.uid = leg.switch_uid AND p.deleted_at IS NULL
        JOIN cabinets rack ON rack.uid = p.cabinet_uid AND rack.deleted_at IS NULL
        JOIN ports fdp ON fdp.uid = leg.fdp_uid AND fdp.deleted_at IS NULL
        JOIN cables c ON c.uid = leg.uid AND c.deleted_at IS NULL AND c.cable_type = leg.cable_type
            AND c.a_port_uid = CASE WHEN leg.side = 'A' THEN p.uid ELSE fdp.uid END
            AND c.z_port_uid = CASE WHEN leg.side = 'A' THEN fdp.uid ELSE p.uid END
        WHERE rack.cabinet_id = ANY(:racks)
        GROUP BY 1,2,3,4,5 ORDER BY 3,4,1,2,5
    """), {'source_uid': SOURCE_UID, 'racks': list(routes)}).all()
    counts = Counter()
    for group in groups:
        route = routes[group.source_rack]
        if group.pod not in route.pods:
            raise ValueError(f'Unexpected FDP {group.pod} for Rack {group.source_rack}.')
        counts[route, group.pod] += group.cable_count
    if len(groups) != 192 or counts != {(route, pod): 4096 for route in ROW_ROUTES for pod in route.pods}:
        raise ValueError('The installed LC scope differs from the reviewed 192 groups and 32,768 cables.')
    return [(group, routes[group.source_rack]) for group in groups]


def ensure_central_openings(session, data, central, station):
    """One shared CENTRAL junction at 410/1201, with two adjacent tier links."""
    created = 0
    openings = []
    for lower in (1, 2):
        matches = [v for v in data['vertical_transitions'] if v['passage_band_uid'] == central['uid']
                   and v['station_in'] == station and (v['lower_tier'], v['upper_tier']) == (lower, lower+1)]
        if matches:
            if len(matches) != 1 or not matches[0]['enabled']:
                raise ValueError('Review the existing CENTRAL opening at Racks 410/1201 before saving.')
            openings.append(matches[0]['uid'])
            continue
        opening = config.save_resource(session, data['layout']['uid'], 'vertical-transitions', dict(
            passage_band_uid=central['uid'], station_in=station, lower_tier=lower, upper_tier=lower+1,
            label=f'CENTRAL Racks 410 / 1201 · Tier {lower}–{lower+1}',
            notes='LC trunk direct drop at the shared CENTRAL row-end junction of racks 410 and 1201.'))
        openings.append(opening['uid'])
        created += 1
    return set(openings), created


def route_group(planner, group, pattern, racks, central_y, openings, tray):
    def row_leg(uid, tier, start, end):
        cross = planner.attachments[uid]['cross_route_uid']
        return planner.shortest(start, end, allow_edge=lambda e:
            e['edge_type'] == 'CROSS_ROUTE' and e['tier'] == tier and e['cross_route_uid'] == cross)

    drop_uid = racks[pattern.drop_rack]
    drop = planner.endpoint(drop_uid, 3)
    start, dest = planner.endpoint(group.source, 3), planner.endpoint(group.destination, 1)
    if not start or not dest or not drop:
        raise ValueError(f'The graph lacks a cabinet takeoff for Rack {group.source_rack} to FDP-{group.pod}.')
    if tray is None:
        upper, entry = (drop[0], central_y, 3), (drop[0], central_y, 1)
        stages = [row_leg(group.source, 3, start, upper), planner.shortest(upper, entry, allow_edge=lambda e:
            e['edge_type'] == 'VERTICAL' and e['vertical_transition_uid'] in openings)]
    else:
        lower = planner.endpoint(drop_uid, 1)
        far = racks[pattern.tray_landing_rack]
        landing = planner.endpoint(far, 1)
        entry = landing[0], central_y, 1
        stages = [row_leg(group.source, 3, start, drop), planner.shortest(drop, lower, allow_edge=lambda e:
            e['edge_type'] == 'VERTICAL' and e['source'][:2] == drop[:2] and e['passage_code'] is None),
            planner.shortest(lower, landing, allow_edge=lambda e: e['id'] == tray['uid']),
            row_leg(far, 1, landing, entry)]
    leave = dest[0], central_y, 1
    stages.extend((planner.shortest(entry, leave, allow_edge=lambda e:
        e['edge_type'] == 'PASSAGE' and e['passage_code'] == 'CENTRAL' and e['tier'] == 1),
        row_leg(group.destination, 1, leave, dest)))
    if not all(stages):
        raise ValueError(f'No complete drawing route for Rack {group.source_rack} to FDP-{group.pod}.')
    return [eid for stage in stages for eid in stage['load_ids']]


def save_routes(session, layout_uid):
    session.scalar(select(RoutingLayout).where(RoutingLayout.uid == layout_uid).with_for_update())
    groups = installed_groups(session)
    data = config.resolved_layout(session, layout_uid)
    central = next(b for b in data['geometry']['bands'] if b['code'] == 'CENTRAL')
    racks = {int(c['cabinet_id']): c['cabinet_uid'] for c in data['cabinets']
             if c['data_hall_id'] == 'DH1-3' and c['cabinet_id'].isdigit()}
    names = {uid: number for number, uid in racks.items()}
    trays = {frozenset((int(t['source']['cabinet_id']), int(t['target']['cabinet_id']))): t for t in data['rack_trays']}
    by_pattern = {}
    for pattern in ROW_ROUTES:
        if pattern.tray_landing_rack is None:
            continue
        tray = trays.get(frozenset((pattern.drop_rack, pattern.tray_landing_rack)))
        if not tray or tray['tier'] != 1 or tray['planar_length_in'] != TRAY_LENGTH_IN:
            raise ValueError(f'Expected the 8 ft Tier 1 tray at Rack {pattern.drop_rack}.')
        by_pattern[pattern] = tray
    before = ReviewPlanner(data, names)
    for pattern in by_pattern:
        start = before.endpoint(racks[pattern.drop_rack], 1)
        end = before.endpoint(racks[pattern.tray_landing_rack], 1)
        if data['layout']['longitudinal_direction'] != 'EAST' or not start or not end or start[0] >= end[0]:
            raise ValueError(f'Expected an eastbound crossing from Rack {pattern.drop_rack}.')
    direct = [before.endpoint(racks[rack], 3) for rack in (410, 1201)]
    if any(point is None for point in direct):
        raise ValueError('Racks 410 and 1201 must have Tier 3 row pathways.')
    stations = {point[0] for point in direct}
    if len(stations) != 1:
        raise ValueError('Racks 410 and 1201 no longer share a CENTRAL station.')
    station, = stations
    if any((station, central['center_in'], tier) not in before.nodes for tier in (1, 2, 3)):
        raise ValueError('The shared CENTRAL junction must already have all three tiers.')
    openings, created = ensure_central_openings(session, data, central, station)
    planner = ReviewPlanner(config.resolved_layout(session, layout_uid), names)
    saved = {(r.source_cabinet_uid, r.destination_cabinet_uid, r.cable_type): r for r in session.scalars(
        select(RoutingManualCableRoute).where(RoutingManualCableRoute.routing_layout_uid == layout_uid))}
    counts = Counter(openings_added=created)
    for group, pattern in groups:
        tray = by_pattern.get(pattern)
        ids = route_group(planner, group, pattern, racks, central['center_in'], openings, tray)
        a, b, start_tier, end_tier = group.source, group.destination, 3, 1
        if names[a] > names[b]:
            a, b, start_tier, end_tier = b, a, end_tier, start_tier
            ids.reverse()
        points, _ = validate_chain(planner, a, b, ids, complete=True, start_tier=start_tier, end_tier=end_tier)
        legs = chain_legs(planner, points, ids)
        if resolve_legs(planner, a, b, legs, start_tier, end_tier)['load_ids'] != ids:
            raise ValueError('The confirmed LC chain could not be restored from its saved intervals.')
        existing = saved.get((a, b, group.cable_type))
        if existing:
            if (existing.legs, existing.start_tier, existing.end_tier) != (legs, start_tier, end_tier):
                raise ValueError(f'A different manual route already exists for Racks {names[a]} and {names[b]}.')
            counts['already_saved'] += 1
        else:
            drop = (f'Tier 1 tray from Rack {pattern.drop_rack} east to Rack {pattern.tray_landing_rack}' if tray else
                    f'direct drop at the CENTRAL row end near Rack {pattern.drop_rack}')
            session.add(RoutingManualCableRoute(uid=str(uuid4()), routing_layout_uid=layout_uid,
                source_cabinet_uid=a, destination_cabinet_uid=b, cable_type=group.cable_type,
                start_tier=start_tier, end_tier=end_tier, legs=legs, revision=1, version=str(uuid4()),
                updated_by=EDITOR, notes=f'DH1-3 LC drawing to FDP-{group.pod}. Tier 3 via {drop} into CENTRAL Tier 1.'))
            counts['routes_added'] += 1
        counts['cables'] += group.cable_count
    session.flush()
    return dict(counts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Commit the checked transaction. The default rolls back.')
    args = parser.parse_args()
    with session_factory()(autoflush=False) as session, session.begin():
        layout = config.find_layout(session, 'LBB01', 'A', 'DH1')
        if layout is None:
            raise ValueError('LBB01 Building A DH1 was not found.')
        result = save_routes(session, layout.uid)
        if not args.apply:
            session.rollback()
    print('Saved' if args.apply else 'Preview (rolled back)', result)


if __name__ == '__main__':
    main()
