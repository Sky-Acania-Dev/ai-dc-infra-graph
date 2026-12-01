"""Explicit flow reversals and storage stops in an ordered manual route."""
from uuid import uuid4
from backend.services.routing_configuration import RoutingConfigurationError


def normalize_maneuvers(planner, ids, maneuvers):
    result, used, identities = {}, set(), set()
    for raw in maneuvers or ():
        value = raw.model_dump() if hasattr(raw, 'model_dump') else dict(raw)
        index, kind = value['after_edge_index'], value['kind']
        if index in used or not 0 <= index < len(ids) or kind not in ('U_TURN', 'SLACK_STORAGE'):
            raise RoutingConfigurationError('Each maneuver needs its own valid horizontal route occurrence.')
        edge = planner.edges.get(ids[index])
        if not edge or edge['edge_type'] == 'VERTICAL':
            raise RoutingConfigurationError('A tier opening cannot host a U-turn or slack storage.')
        if kind == 'U_TURN' and (index + 1 >= len(ids) or ids[index + 1] != ids[index]):
            raise RoutingConfigurationError('A U-turn must immediately return along its incoming segment in the opposite direction.')
        from backend.services.routing_storage import edge_interval
        owner_kind, owner_uid, lo, hi = edge_interval(planner, edge)
        start = lo if value.get('host_start_in') is None else value['host_start_in']
        end = hi if value.get('host_end_in') is None else value['host_end_in']
        if not 0 <= start <= lo < hi <= end:
            raise RoutingConfigurationError('The maneuver hosting interval must contain its incoming segment.')
        intervals = sorted((a, b) for e in planner.edges.values() if e['tier'] == edge['tier'] and e['edge_type'] != 'VERTICAL'
                           for k, u, a, b in [edge_interval(planner, e)] if (k, u) == (owner_kind, owner_uid))
        covered = start
        for a, b in intervals:
            if a <= covered < b: covered = b
            if covered >= end: break
        if covered < end:
            raise RoutingConfigurationError('The maneuver interval contains a disabled or missing pathway.')
        if value.get('position_in') is not None and not 0 <= value['position_in'] <= end - start:
            raise RoutingConfigurationError('The optional storage position must be inside its hosting interval.')
        uid = value.get('uid') or str(uuid4())
        if uid in identities:
            raise RoutingConfigurationError('Use a distinct identity for every maneuver occurrence.')
        used.add(index); identities.add(uid)
        result[index] = dict(uid=uid, after_edge_index=index, kind=kind, owner_kind=owner_kind, owner_uid=owner_uid,
            tier=edge['tier'], host_start_in=start, host_end_in=end, position_in=value.get('position_in'),
            extra_length_in=value.get('extra_length_in'), notes=value.get('notes', ''),
            label=planner.span_by_id[edge['segment_id']]['label'], turnaround_source='SCHEMATIC_SEGMENT_END' if kind == 'U_TURN' else None)
    return result


def active_visited(points, maneuvers):
    turns = [m['after_edge_index'] + 1 for m in maneuvers or () if m['kind'] == 'U_TURN']
    return set(points[max(turns, default=0):])


def with_maneuvers(route, maneuvers):
    if maneuvers:
        route['maneuvers'] = list(maneuvers)
        route['extra_stored_length_in'] = sum(m['extra_length_in'] or 0 for m in maneuvers)
        route['unspecified_storage_length_count'] = sum(m['extra_length_in'] is None for m in maneuvers)
    return route
