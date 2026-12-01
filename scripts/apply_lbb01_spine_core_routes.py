"""Preview or save validated LBB01 S-C drawing routes against the current local graph."""

import argparse
from collections import Counter
from uuid import uuid4

from sqlalchemy import select, text

from backend.persistence.postgresql.routing_models import RoutingLayout, RoutingManualCableRoute
from backend.persistence.postgresql.session import session_factory
from backend.services import routing_configuration as config
from backend.services.routing_configuration import find_layout
from backend.services.routing_inventory_review import inventory_review_context
from backend.services.routing_lbb01_spine_core import SCHEMATIC_EDITOR, ROUTES_BY_ROWS, plan_drawn_route
from backend.services.routing_manual_paths import chain_legs, resolve_legs, validate_chain


def ensure_row_82_north_drop(session, layout_uid):
    """The confirmed Row 9 NORTH drop uses two distinct adjacent-tier openings."""
    data = config.resolved_layout(session, layout_uid)
    north = next(b for b in data['geometry']['bands'] if b['code'] == 'NORTH')
    north_field = next(b for b in data['bands'] if b['code'] == 'NORTH_FIELD')
    row = next(r for r in data['geometry']['cabinet_rows']
               if r['row_field_band_uid'] == north_field['uid']
               and r['cabinet_number_start'] is not None
               and r['cabinet_number_start'] <= 882 <= r['cabinet_number_end'])
    cross = next(r for r in data['geometry']['cross_routes'] if r['cabinet_row_uid'] == row['uid'])
    openings = [v for v in data['vertical_transitions'] if v['passage_band_uid'] == north['uid']
                and v['station_in'] == cross['station_in']]
    if not any(v['enabled'] and (v['lower_tier'], v['upper_tier']) == (2, 3) for v in openings):
        raise ValueError('The existing Row 9 NORTH Tier 2–3 opening must be enabled.')
    lower = [v for v in openings if (v['lower_tier'], v['upper_tier']) == (1, 2)]
    if lower:
        if len(lower) != 1 or not lower[0]['enabled']:
            raise ValueError('Review the existing Row 9 NORTH Tier 1–2 opening before saving.')
        return 0
    config.save_resource(session, layout_uid, 'vertical-transitions', dict(
        passage_band_uid=north['uid'], cross_route_uid=cross['uid'], station_in=cross['station_in'],
        lower_tier=1, upper_tier=2,
        label='NORTH Row 9 · Tier 1–2 drop',
        notes='Confirmed S-C path from Racks 082–089: cross the hall on Tier 3, then drop to NORTH Tier 1.'))
    return 1


def save_row_82_routes(session, layout_uid):
    session.scalar(select(RoutingLayout).where(RoutingLayout.uid == layout_uid).with_for_update())
    added = ensure_row_82_north_drop(session, layout_uid)
    counts = apply_routes(session, layout_uid, apply=True, core_row=82)
    allowed = {'saved', 'already saved and valid', 'existing manual preserved'}
    if (sum(n for (outcome, unit), n in counts.items() if unit == 'groups' and outcome in allowed) != 64
            or sum(n for (_, unit), n in counts.items() if unit == 'cables') != 8192):
        raise ValueError(f'The corrected Racks 082–089 scope differs from 64 valid groups / 8,192 cables: {counts}')
    session.flush()
    return added, counts


def refresh_saved_route(session, layout_uid, group, planner, bands):
    """Apply an explicit drawing revision, preserving technician-owned assignments."""
    existing = session.scalar(select(RoutingManualCableRoute).where(
        RoutingManualCableRoute.routing_layout_uid == layout_uid,
        RoutingManualCableRoute.source_cabinet_uid == group['source_cabinet_uid'],
        RoutingManualCableRoute.destination_cabinet_uid == group['destination_cabinet_uid'],
        RoutingManualCableRoute.cable_type == group['cable_type']))
    if not existing or existing.updated_by != SCHEMATIC_EDITOR:
        raise ValueError('Only an existing drawing-owned route can be refreshed.')
    metadata = group['spine_core_design']
    design = ROUTES_BY_ROWS[tuple(sorted((metadata['core_row'], metadata['spine_row'])))]
    a, b = existing.source_cabinet_uid, existing.destination_cabinet_uid
    route, error = plan_drawn_route(planner, bands, a, b, int(group['source_cabinet_id']), design)
    if not route:
        raise ValueError(error)
    start, end = route['points'][0]['tier'], route['points'][-1]['tier']
    ids = route['load_ids']
    points, _ = validate_chain(planner, a, b, ids, complete=True, start_tier=start, end_tier=end)
    legs = chain_legs(planner, points, ids)
    if resolve_legs(planner, a, b, legs, start, end)['load_ids'] != ids:
        raise RuntimeError('The revised drawing route did not round-trip through its saved intervals.')
    if (existing.legs, existing.start_tier, existing.end_tier) == (legs, start, end):
        return 'already matches drawing'
    existing.legs, existing.start_tier, existing.end_tier = legs, start, end
    existing.revision += 1
    existing.version = str(uuid4())
    existing.notes = (f'LBB01 S-C route, family {design.family}, {design.passage} Tier {design.passage_tier}. '
                      f'Core row Tier {design.core_tier or design.passage_tier} to passage opening.')
    return 'updated'


def refresh_row_1042_routes(session, layout_uid):
    session.scalar(select(RoutingLayout).where(RoutingLayout.uid == layout_uid).with_for_update())
    review, planner = inventory_review_context(session, layout_uid)
    data = config.resolved_layout(session, layout_uid)
    bands = {b['uid']: b for b in data['geometry']['bands']}
    groups = [g for g in review['groups'] if (g.get('spine_core_design') or {}).get('core_row') == 1042]
    if len(groups) != 64 or sum(g['count'] for g in groups) != 8192:
        raise ValueError('The Racks 1042–1049 scope differs from 64 groups / 8,192 cables.')
    counts = Counter()
    for group in groups:
        if not group.get('spine_core_route_saved'):
            raise ValueError('The revised scope must contain drawing-owned saved routes only.')
        outcome = refresh_saved_route(session, layout_uid, group, planner, bands)
        counts[outcome, 'groups'] += 1
        counts[outcome, 'cables'] += group['count']
    session.flush()
    return counts


def apply_routes(session, layout_uid, *, apply=False, core_row=None):
    if apply:
        session.scalar(select(RoutingLayout).where(RoutingLayout.uid == layout_uid).with_for_update())
    review, planner = inventory_review_context(session, layout_uid)
    counts = Counter()
    for group in review['groups']:
        design = group.get('spine_core_design')
        if not design or core_row is not None and design['core_row'] != core_row:
            continue
        if group['route_source'] == 'MANUAL':
            if not group['spine_core_route_saved']:
                outcome = 'existing manual preserved'
            elif group['manual_status'] == 'VALID':
                outcome = 'already saved and valid'
            else:
                outcome = f"saved route needs review: {group['reason']}"
        elif group['route'] and group['route']['method'] == 'SCHEMATIC':
            a, b = group['source_cabinet_uid'], group['destination_cabinet_uid']
            start, end = group['start_tier'], group['end_tier']
            ids = [review['planning_segments'][i]['id'] for i in group['route']['edge_indices']]
            points, _ = validate_chain(planner, a, b, ids, complete=True, start_tier=start, end_tier=end)
            legs = chain_legs(planner, points, ids)
            if resolve_legs(planner, a, b, legs, start, end)['load_ids'] != ids:
                raise RuntimeError('A drawing route did not round-trip through the saved route format.')
            outcome = 'saved' if apply else 'ready to save'
            if apply:
                session.add(RoutingManualCableRoute(
                    uid=str(uuid4()), routing_layout_uid=layout_uid, source_cabinet_uid=a, destination_cabinet_uid=b,
                    cable_type=group['cable_type'], legs=legs, version=str(uuid4()), revision=1,
                    start_tier=start, end_tier=end, updated_by=SCHEMATIC_EDITOR,
                    notes=f"LBB01 S-C route, family {design['family']}, {design['passage']} Tier {design['passage_tier']}. "
                          + (f"Core row Tier {design['core_row_tier']} to passage opening."
                             if design.get('core_row_tier') else "Core row takeoff on passage level is schematic."),
                ))
        else:
            outcome = group['reason']
        counts[outcome, 'groups'] += 1
        counts[outcome, 'cables'] += group['count']
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save validated routes. The default is read-only.')
    parser.add_argument('--core-row', type=int, help='Limit the save to one Core row, identified by its first active rack.')
    args = parser.parse_args()
    with session_factory()(autoflush=False) as session, session.begin():
        if not args.apply and args.core_row not in (82, 1042):
            session.execute(text('SET TRANSACTION READ ONLY'))
        layout = find_layout(session, 'LBB01', 'A', 'DH1')
        if layout is None:
            raise RuntimeError('LBB01 A DH1 routing layout was not found.')
        if args.core_row == 82:
            added, counts = save_row_82_routes(session, layout.uid)
            print(f'Row 9 NORTH Tier 1–2 openings added: {added}')
            if not args.apply:
                session.rollback()
                print('Preview transaction rolled back.')
        elif args.core_row == 1042:
            counts = refresh_row_1042_routes(session, layout.uid)
            if not args.apply:
                session.rollback()
                print('Preview transaction rolled back.')
        else:
            counts = apply_routes(session, layout.uid, apply=args.apply, core_row=args.core_row)
    for outcome in sorted({outcome for outcome, _ in counts}):
        print(f"{outcome}: {counts[outcome, 'groups']} groups, {counts[outcome, 'cables']} cables")


if __name__ == '__main__':
    main()
