"""Compare legacy/optimized full-inventory saves; roll back every test assignment."""
from contextlib import ExitStack
from itertools import islice
import json
from pathlib import Path
from time import perf_counter
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from backend.main import app
from backend.api.auth import require_manager
from backend.api.routing import routing_session
from backend.persistence.postgresql.session import create_postgresql_engine
from backend.services.routing_cable_review import review_context
from backend.services.routing_manual_routes import update_manual_batch
from backend.services.routing_review_snapshot import RoutingReviewSnapshot
from backend.services import routing_inventory_review as inventory
from backend.services.routing_configuration import find_layout
from tests.performance.check_routing_storage import fingerprint
from tests.unit.test_routing_review_changes import apply_changes


def legacy_rebuild(self, session, layout_uid, scope, planner):
    return review_context(session, layout_uid, scope)[0]


def legacy_endpoint(layout_uid, request, user):
    require_manager(user)
    with routing_session() as session:
        return update_manual_batch(session, layout_uid, request, user.uid)


def comparable(review):
    return {k: v for k, v in review.items() if k != 'build_ms'}


def audit():
    engine = create_postgresql_engine()
    if not (engine.url.database or '').startswith('junction_test_'):
        raise RuntimeError('Use an isolated junction_test_* database only.')
    results = {}
    with engine.connect() as connection:
        outer = connection.begin()
        factory = sessionmaker(bind=connection, autoflush=False, expire_on_commit=False, join_transaction_mode='create_savepoint')
        try:
            with factory() as session:
                before, manual_count = fingerprint(session)
                uid = find_layout(session, 'LBB01', 'A', 'DH1').uid
                review, planner = inventory.inventory_review_context(session, uid)
            selected = list(islice((g for g in review['groups'] if g['route'] and g['route_source'] == 'DEFAULT'
                        and planner.route(g['source_cabinet_uid'], g['destination_cabinet_uid'], 1, 1)), 12))
            payload = dict(scope='hall', topology_revision=review['topology_revision'], notes='Rollback-only save performance audit',
                groups=[dict(group_uid=g['uid'], expected_version=None, start_tier=1, end_tier=1,
                    segment_ids=planner.route(g['source_cabinet_uid'], g['destination_cabinet_uid'], 1, 1)['load_ids']) for g in selected])
            route = next(route for route in app.routes if getattr(route, 'path', '').endswith('/manual-routes/batch'))
            with patch('backend.api.routing.session_factory', return_value=factory), TestClient(app) as client:
                for mode in ('legacy', 'optimized', 'changes'):
                    trial = connection.begin_nested()
                    try:
                        with ExitStack() as stack:
                            if mode == 'legacy':
                                stack.enter_context(patch.object(RoutingReviewSnapshot, 'rebuild', legacy_rebuild))
                                stack.enter_context(patch.object(route.dependant, 'call', legacy_endpoint))
                            counts = stack.enter_context(patch.object(inventory, 'inventory_counts', wraps=inventory.inventory_counts))
                            layout = stack.enter_context(patch.object(inventory, 'resolved_layout', wraps=inventory.resolved_layout))
                            graph = stack.enter_context(patch.object(inventory, 'ReviewPlanner', wraps=inventory.ReviewPlanner))
                            started = perf_counter()
                            body = {**payload, 'response_mode': 'changes', 'expected_review_revision': review['review_revision']} if mode == 'changes' else payload
                            response = client.post(f'/routing/layouts/{uid}/manual-routes/batch', json=body)
                            seconds = round(perf_counter()-started, 3)
                            assert response.status_code == 200, response.text[:1000]
                            results[mode] = dict(seconds=seconds, inventory_reads=counts.call_count, layout_reads=layout.call_count,
                                graph_builds=graph.call_count, response_bytes=len(response.content))
                        value = response.json()
                        saved = apply_changes(review, value['review_patch']) if mode == 'changes' else value['review']
                        fresh = client.get(f'/routing/layouts/{uid}/cable-review?scope=hall')
                        assert fresh.status_code == 200
                        assert comparable(saved) == comparable(fresh.json()), 'Save response differs from a fresh authoritative review'
                        assert client.post(f'/routing/layouts/{uid}/manual-routes/batch', json=body).status_code == 409
                        if mode == 'changes':
                            patch_value = value['review_patch']
                            results[mode].update(changed_groups=len(patch_value['group_updates']), changed_loads=len(patch_value['load_updates']))
                            Path('tmp/review-changes-fixture.json').write_text(json.dumps(dict(before=review, patch=patch_value, after=fresh.json())), encoding='utf-8')
                    finally:
                        trial.rollback()
                    with factory() as session:
                        assert fingerprint(session) == (before, manual_count)
        finally:
            outer.rollback()
    with Session(engine) as session:
        assert fingerprint(session) == (before, manual_count)
    result = dict(inventory_cable_count=review['inventory_cable_count'], actual_group_count=len(review['groups']),
        edited_groups=len(selected), edited_cables=sum(g['count'] for g in selected), trials=results,
        improvement_percent=round((1-results['optimized']['seconds']/results['legacy']['seconds'])*100, 1),
        response_reduction_percent=round((1-results['changes']['response_bytes']/results['optimized']['response_bytes'])*100, 2),
        fresh_read_matches=True, conflicts_rejected=True, manual_routes_preserved=True, manual_route_count=manual_count,
        manual_routes_sha256=before, rolled_back=True)
    Path('tmp/routing-manual-save-audit.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    audit()
