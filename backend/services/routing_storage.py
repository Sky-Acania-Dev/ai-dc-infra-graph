"""Segment-hosted local maneuvers, independent of manual/default route assignments.

Physical owners and integer-inch intervals are persisted, never generated graph IDs.
This first pass annotates local storage; it does not enable graph backtracking.
"""
from uuid import uuid4
from sqlalchemy import select

from backend.persistence.postgresql.routing_models import RoutingCableStorage, RoutingLayout
from backend.services.routing_configuration import RoutingConfigurationError, RoutingNotFound
from backend.services.routing_review_changes import stamp_review, mutation_result


def group_key(group):
    return group['source_cabinet_uid'], group['destination_cabinet_uid'], group['cable_type']


def edge_interval(planner, edge):
    span = planner.span_by_id[edge['segment_id']]
    if edge['edge_type'] == 'RACK_TRAY':
        return 'RACK_TRAY', span['rack_tray_uid'], 0, edge['planar_length_in']
    axis = 0 if span['passage_band_uid'] else 1
    return ('PASSAGE' if axis == 0 else 'CROSS_ROUTE', span['passage_band_uid'] or span['cross_route_uid'],
            min(edge['source'][axis], edge['target'][axis]), max(edge['source'][axis], edge['target'][axis]))


def route_runs(review, planner, group):
    """Directed, contiguous owner intervals; independent of graph subdivision."""
    route = group['route']
    if not route:
        return []
    ids = route.get('load_ids')
    if ids is None:
        ids = [review['planning_segments'][i]['id'] for i in route['edge_indices']]
    start = route.get('start') or route['points'][0]
    current = start['x_in'], start['y_in'], start['tier']
    runs = []
    for eid in ids:
        edge = planner.edges[eid]
        target = edge['target'] if current == edge['source'] else edge['source']
        if edge['edge_type'] != 'VERTICAL':
            kind, uid, lo, hi = edge_interval(planner, edge)
            direction = 1 if current < target else -1
            run = dict(owner_kind=kind, owner_uid=uid, tier=edge['tier'], start_in=lo, end_in=hi,
                       direction=direction, load_ids=[eid], segment_ids=[edge['segment_id']])
            previous = runs[-1] if runs else None
            if previous and all(previous.get(k) == run[k] for k in ('owner_kind', 'owner_uid', 'tier', 'direction')) and (
                    previous['end_in'] == lo if direction == 1 else previous['start_in'] == hi):
                previous['start_in'], previous['end_in'] = min(previous['start_in'], lo), max(previous['end_in'], hi)
                previous['load_ids'].append(eid)
                previous['segment_ids'] = list(dict.fromkeys(previous['segment_ids'] + run['segment_ids']))
            else:
                runs.append(run)
        else:
            # A tier opening separates visits even if the route later returns to an owner.
            runs.append(dict(owner_kind='VERTICAL'))
        current = target
    return [run for run in runs if run['owner_kind'] != 'VERTICAL']


def host_segment(planner, segment_id, tier):
    edges = [e for e in planner.edges.values() if e['segment_id'] == segment_id and e['tier'] == tier and e['edge_type'] != 'VERTICAL']
    if not edges:
        raise RoutingConfigurationError('Choose an enabled horizontal segment on the selected tier; an opening cannot store slack.')
    kind, uid, _, _ = edge_interval(planner, edges[0])
    intervals = [edge_interval(planner, e) for e in edges]
    return dict(owner_kind=kind, owner_uid=uid, tier=tier, start_in=min(i[2] for i in intervals), end_in=max(i[3] for i in intervals))


def match_host(review, planner, group, host, position=None, direction=None):
    for run in route_runs(review, planner, group):
        if not all(run[k] == host[k] for k in ('owner_kind', 'owner_uid', 'tier')):
            continue
        lo, hi = max(run['start_in'], host['start_in']), min(run['end_in'], host['end_in'])
        if lo >= hi or direction is not None and direction != run['direction']:
            continue
        if position is not None and not lo <= position <= hi:
            continue
        edges = []
        for eid in run['load_ids']:
            edge = planner.edges[eid]
            _, _, edge_lo, edge_hi = edge_interval(planner, edge)
            if edge_lo < hi and edge_hi > lo:
                edges.append(edge)
        return dict(direction=run['direction'], covered_start_in=lo, covered_end_in=hi,
                    load_ids=[e['id'] for e in edges], segment_ids=list(dict.fromkeys(e['segment_id'] for e in edges)))
    raise RoutingConfigurationError('Every selected group must already use the hosting segment on this tier, including the proposed position. Edit its route first.')


def assignment_view(review, planner, group, row):
    fields = ('uid', 'kind', 'owner_kind', 'owner_uid', 'tier', 'start_in', 'end_in', 'direction',
              'position_in', 'extra_length_in', 'notes', 'version', 'revision', 'updated_by')
    value = {k: getattr(row, k) for k in fields}
    value.update(position_source='MANUAL' if row.position_in is not None else 'UNSPECIFIED',
                 length_source='MANUAL' if row.extra_length_in is not None else 'UNSPECIFIED')
    try:
        value.update(match_host(review, planner, group, value, row.position_in, row.direction), status='VALID', reason=None)
        value['label'] = planner.span_by_id[value['segment_ids'][0]]['label']
    except RoutingConfigurationError:
        value.update(status='NEEDS_REVIEW', reason='The current route no longer uses this storage interval, direction, tier, or position. The assignment was retained; reassign or remove it explicitly.',
                     load_ids=[], segment_ids=[], label='Saved pathway interval')
    return value


def attach_storage(session, layout_uid, review, planner):
    rows = {(r.source_cabinet_uid, r.destination_cabinet_uid, r.cable_type): r
            for r in session.scalars(select(RoutingCableStorage).where(RoutingCableStorage.routing_layout_uid == layout_uid))}
    for group in review['groups']:
        row = rows.get(group_key(group))
        if row:
            group['storage_assignment'] = assignment_view(review, planner, group, row)
    return stamp_review(review)


def update_storage_batch(session, layout_uid, request, user_uid):
    from backend.services.routing_cable_review import review_context
    from backend.services.routing_manual_routes import RoutingRouteConflict, check_topology

    layout = session.scalar(select(RoutingLayout).where(RoutingLayout.uid == layout_uid).with_for_update())
    if not layout:
        raise RoutingNotFound('Routing layout was not found.')
    review, planner = review_context(session, layout_uid, request.scope)
    check_topology(review, request.topology_revision)
    groups = {g['uid']: g for g in review['groups']}
    saved = {(r.source_cabinet_uid, r.destination_cabinet_uid, r.cable_type): r for r in session.scalars(
        select(RoutingCableStorage).where(RoutingCableStorage.routing_layout_uid == layout_uid).with_for_update())}
    host = None if request.remove else host_segment(planner, request.segment_id, request.tier)
    position = None if request.position_in is None or host is None else host['start_in'] + request.position_in
    if host and position is not None and not host['start_in'] <= position <= host['end_in']:
        raise RoutingConfigurationError('The position must fall within the hosting segment.')
    changes = []
    # Check all groups, versions and positions before changing any record.
    for item in request.groups:
        group = groups.get(item.group_uid)
        if group is None:
            raise RoutingNotFound('A selected cable group is no longer in this routing inventory.')
        key = group_key(group)
        row = saved.get(key)
        if (row.version if row else None) != item.expected_version or group['manual_version'] != item.expected_manual_version:
            raise RoutingRouteConflict('A storage assignment or manual route changed in another session. Reload before applying this batch.')
        match = None if request.remove else match_host(review, planner, group, host, position)
        changes.append((key, row, match))
    for key, row, match in changes:
        if request.remove:
            if row:
                session.delete(row)
            continue
        if row is None:
            row = RoutingCableStorage(uid=str(uuid4()), routing_layout_uid=layout_uid,
                source_cabinet_uid=key[0], destination_cabinet_uid=key[1], cable_type=key[2], revision=0)
            session.add(row)
            saved[key] = row
        for k, v in host.items():
            setattr(row, k, v)
        row.direction, row.position_in, row.extra_length_in = match['direction'], position, request.extra_length_in
        row.kind, row.notes, row.updated_by = request.kind, request.notes, user_uid
        row.version, row.revision = str(uuid4()), row.revision + 1
    session.flush()
    # Patch only storage metadata into the same read snapshot; avoid rebuilding all routes.
    groups_by_key = {group_key(g): g for g in groups.values()}
    updated = {}
    for key, row, _ in changes:
        group = groups_by_key[key]
        group = dict(group)
        if request.remove:
            group.pop('storage_assignment', None)
        else:
            group['storage_assignment'] = assignment_view(review, planner, group, saved[key])
        updated[group['uid']] = group
    after = stamp_review({**review, 'groups': [updated.get(g['uid'], g) for g in review['groups']]})
    return mutation_result(review, after, request)
