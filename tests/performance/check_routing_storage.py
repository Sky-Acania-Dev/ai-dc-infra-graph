"""Actual-inventory storage audit. Writes are rolled back in a test database only."""
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
from time import perf_counter
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from backend.main import app
from backend.persistence.postgresql.session import create_postgresql_engine
from backend.persistence.postgresql.routing_models import RoutingCableStorage, RoutingManualCableRoute
from backend.services.routing_configuration import find_layout, record
from backend.services.routing_inventory_review import inventory_review_context
from backend.services.routing_storage import edge_interval, host_segment


def fingerprint(session):
    rows = [record(row) for row in session.scalars(select(RoutingManualCableRoute).order_by(RoutingManualCableRoute.uid))]
    return sha256(json.dumps(rows, sort_keys=True, default=str).encode()).hexdigest(), len(rows)


def audit():
    engine = create_postgresql_engine()
    if not (engine.url.database or '').startswith('junction_test_'):
        raise RuntimeError('Use an isolated junction_test_* database only.')
    started = perf_counter()
    with engine.connect() as connection:
        transaction = connection.begin()
        factory = sessionmaker(bind=connection, autoflush=False, expire_on_commit=False, join_transaction_mode='create_savepoint')
        try:
            with factory() as session:
                before, manual_count = fingerprint(session)
                storage_before = list(session.scalars(select(RoutingCableStorage.uid)))
                layout_uid = find_layout(session, 'LBB01', 'A', 'DH1').uid
                review, planner = inventory_review_context(session, layout_uid)
                by_edge = defaultdict(list)
                for group in review['groups']:
                    if not group['route'] or group.get('storage_assignment'):
                        continue
                    for i in group['route']['edge_indices']:
                        edge = review['planning_segments'][i]
                        if edge['edge_type'] != 'VERTICAL':
                            by_edge[edge['id']].append(group)
                eid, members = max(by_edge.items(), key=lambda pair: len(pair[1]))
                selected = sorted(members, key=lambda group: (group['route_source'] != 'MANUAL', group['uid']))[:12]
                edge = planner.edges[eid]
                host = host_segment(planner, edge['segment_id'], edge['tier'])
                _, _, lo, hi = edge_interval(planner, edge)
                position = (lo + hi) // 2 - host['start_in']
            with patch('backend.api.routing.session_factory', return_value=factory), TestClient(app) as client:
                url = f'/routing/layouts/{layout_uid}/cable-storage/batch'
                payload = dict(scope='hall', topology_revision=review['topology_revision'], segment_id=edge['segment_id'],
                    tier=edge['tier'], kind='SLACK_STORAGE', position_in=position, extra_length_in=192,
                    groups=[dict(group_uid=g['uid'], expected_version=None, expected_manual_version=g['manual_version']) for g in selected])
                request_started = perf_counter()
                saved = client.post(url, json=payload)
                seconds = round(perf_counter() - request_started, 3)
                assert saved.status_code == 200, saved.text[:1000]
                saved_review = saved.json()['review']
                targets = {g['uid']: g for g in saved_review['groups'] if g['uid'] in {g['uid'] for g in selected}}
                assert len(targets) == len(selected)
                original = {g['uid']: g for g in review['groups']}
                for group in saved_review['groups']:
                    assert {k: v for k, v in group.items() if k != 'storage_assignment'} == {k: v for k, v in original[group['uid']].items() if k != 'storage_assignment'}
                assert all(g['storage_assignment']['status'] == 'VALID' and g['storage_assignment']['extra_length_in'] == 192 for g in targets.values())
                assert client.post(url, json=payload).status_code == 409
                loaded = client.get(f'/routing/layouts/{layout_uid}/cable-review?scope=hall')
                assert loaded.status_code == 200
                reloaded = {g['uid']: g for g in loaded.json()['groups'] if g['uid'] in targets}
                assert all(reloaded[uid]['storage_assignment'] == group['storage_assignment'] for uid, group in targets.items())
                remove = dict(scope='hall', topology_revision=review['topology_revision'], remove=True,
                    groups=[dict(group_uid=g['uid'], expected_version=g['storage_assignment']['version'], expected_manual_version=g['manual_version']) for g in targets.values()])
                removed = client.post(url, json=remove)
                assert removed.status_code == 200
                assert not any(g.get('storage_assignment') for g in removed.json()['review']['groups'] if g['uid'] in targets)
            with factory() as session:
                assert fingerprint(session) == (before, manual_count)
            result = dict(inventory_cable_count=review['inventory_cable_count'], actual_group_count=len(review['groups']),
                edited_groups=len(selected), edited_cables=sum(g['count'] for g in selected), save_seconds=seconds,
                manual_route_count=manual_count, manual_routes_sha256=before, all_route_chains_unchanged=True,
                save_reload_matched=True, stale_save_rejected=True, storage_removed=True)
        finally:
            transaction.rollback()
    with Session(engine) as session:
        assert fingerprint(session) == (before, manual_count)
        assert list(session.scalars(select(RoutingCableStorage.uid))) == storage_before
    result.update(rolled_back=True, seconds=round(perf_counter()-started, 3))
    Path('tmp/routing-storage-audit.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    audit()
