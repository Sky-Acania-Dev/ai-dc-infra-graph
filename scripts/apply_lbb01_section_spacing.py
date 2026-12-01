"""Apply the measured LBB01 Building A section spacing and verify saved routes."""

import argparse
from collections import defaultdict
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import select

from backend.persistence.postgresql import routing_models as db
from backend.persistence.postgresql.session import session_factory
from backend.services import routing_configuration as config
from backend.services.routing_geometry import resolve_geometry
from backend.services.routing_manual_paths import resolve_legs
from backend.services.routing_planning import ReviewPlanner


def station_map(before, after):
    """Map the existing path endpoints by their physical anchors."""
    mapping = defaultdict(set)
    mapping[0].add(0)
    mapping[before['hall_length_in']].add(after['hall_length_in'])
    new_routes = {r['uid']: r for r in after['cross_routes']}
    for route in before['cross_routes']:
        mapping[route['station_in']].add(new_routes[route['uid']]['station_in'])
    return mapping


def rebase_legs(legs, anchors, fixed_stations):
    result = []
    for leg in legs:
        changed = dict(leg)
        passage = leg.get('passage_band_uid')
        if passage:
            for field in ('start_in', 'end_in'):
                station = leg[field]
                candidates = set(anchors.get(station, ()))
                if (passage, station) in fixed_stations:
                    candidates.add(station)
                if len(candidates) != 1:
                    raise config.RoutingConfigurationError(f'Saved passage endpoint {station} in has no unique geometry anchor.')
                changed[field], = candidates
        result.append(changed)
    return result


def apply_spacing(session, layout_uid):
    layout = session.scalar(select(db.RoutingLayout).where(db.RoutingLayout.uid == layout_uid).with_for_update())
    if not layout or layout.physical_hall_code != 'DH1' or layout.room_uid not in ('LBB01:A:DH1', 'LBB01:A:DH1-1'):
        raise config.RoutingConfigurationError('The field measurement is scoped to LBB01 Building A DH1.')
    target = config.LBB01_SECTION_EXTRA_GAP_IN
    if layout.section_extra_gap_in not in (216, target) or layout.row_pair_module_in != 264:
        raise config.RoutingConfigurationError('Review the custom bay dimensions before applying this measurement.')

    before = config.resolved_layout(session, layout_uid)
    manuals = list(session.scalars(select(db.RoutingManualCableRoute)
                   .where(db.RoutingManualCableRoute.routing_layout_uid == layout_uid).with_for_update()))
    before_planner = ReviewPlanner(before, [c['cabinet_uid'] for c in before['cabinets']])
    lengths = {}
    for row in manuals:
        route = resolve_legs(before_planner, row.source_cabinet_uid, row.destination_cabinet_uid, row.legs, row.start_tier, row.end_tier)
        lengths[row.uid] = route['planar_length_in']
    if layout.section_extra_gap_in == target:
        return dict(extra_gap_in=target, checked_routes=len(manuals), updated_routes=0, changed_lengths=0)

    # Explicitly recorded stations stay fixed. For coincident fixed and derived
    # anchors, a plain saved interval cannot disambiguate which was intended.
    fixed_stations = {(row['passage_band_uid'], row['station_in'])
                      for table in ('vertical_transitions', 'junction_areas') for row in before[table]
                      if row['cross_route_uid'] is None and row['station_in'] is not None}
    for annotation in before['segment_annotations']:
        if passage := annotation['passage_band_uid']:
            fixed_stations.update((passage, annotation[key]) for key in ('start_station_in', 'end_station_in'))
    proposed = {**before, 'layout': {**before['layout'], 'section_extra_gap_in': target}}
    anchors = station_map(before['geometry'], resolve_geometry(proposed))
    config.update_layout(session, layout_uid, {'section_extra_gap_in': target})
    after = config.resolved_layout(session, layout_uid)
    planner = ReviewPlanner(after, [c['cabinet_uid'] for c in after['cabinets']])
    changed = changed_lengths = 0
    length_delta_in = set()
    for row in manuals:
        legs = rebase_legs(row.legs, anchors, fixed_stations)
        route = resolve_legs(planner, row.source_cabinet_uid, row.destination_cabinet_uid, legs, row.start_tier, row.end_tier)
        delta = route['planar_length_in'] - lengths[row.uid]
        if delta:
            changed_lengths += 1
            length_delta_in.add(delta)
        if row.legs != legs:
            row.legs = legs
            row.version = str(uuid4())
            row.updated_at = datetime.now(timezone.utc)
            changed += 1
    session.flush()
    return dict(extra_gap_in=target, checked_routes=len(manuals), updated_routes=changed,
                changed_lengths=changed_lengths, length_delta_in=sorted(length_delta_in))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Commit the checked update. The default previews in a rolled-back transaction.')
    args = parser.parse_args()
    with session_factory()(autoflush=False) as session, session.begin():
        layout = config.find_layout(session, 'LBB01', 'A', 'DH1')
        if layout is None:
            raise RuntimeError('LBB01 Building A DH1 routing layout was not found.')
        result = apply_spacing(session, layout.uid)
        if not args.apply:
            session.rollback()
    print('Applied' if args.apply else 'Preview (rolled back)', result)


if __name__ == '__main__':
    main()
