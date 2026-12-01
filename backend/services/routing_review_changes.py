"""Versioned, indexed review deltas; fall back to a full response for a stale client."""
from hashlib import sha256
import json


def stamp_review(review):
    if review.get('encoding') == 'indexed-v1':
        # Include membership, metadata, routes, storage and graph-table ordering. Timing is volatile.
        payload = {k: v for k, v in review.items() if k not in ('review_revision', 'build_ms')}
        review['review_revision'] = sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return review


def mutation_result(before, after, request):
    uids = [g.group_uid for g in request.groups]
    full = dict(updated_group_uids=uids, review=after)
    if (request.response_mode != 'changes' or before.get('encoding') != 'indexed-v1'
            or not request.expected_review_revision or request.expected_review_revision != before.get('review_revision')):
        return full
    if (before['planning_segments'] != after['planning_segments']
            or [g['uid'] for g in before['groups']] != [g['uid'] for g in after['groups']]):
        return full
    selected = set(uids)
    changes, affected = [], set()
    for index, (old, new) in enumerate(zip(before['groups'], after['groups'])):
        if new['uid'] not in selected or old == new:
            continue
        changes.append(dict(index=index, value=new))
        for group in (old, new):
            if group['route']:
                affected.update(group['route']['edge_indices'])
    old_loads = {load['edge_index']: load for load in before['loads']}
    new_loads = {load['edge_index']: load for load in after['loads']}
    loads = [dict(edge_index=index, value=new_loads.get(index)) for index in sorted(affected)
             if old_loads.get(index) != new_loads.get(index)]
    summary = {k: v for k, v in after.items() if k not in ('groups', 'loads', 'planning_segments', 'cables', 'cabinet_uids')}
    return dict(updated_group_uids=uids, review_patch=dict(encoding='review-changes-v1',
        base_review_revision=before['review_revision'], review_revision=after['review_revision'],
        topology_revision=after['topology_revision'], group_count=len(after['groups']), segment_count=len(after['planning_segments']),
        group_updates=changes, load_updates=loads, summary=summary))
