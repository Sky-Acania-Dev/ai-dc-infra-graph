"""Atomic local storage assignments never rewrite actual cable routes."""
import copy
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import select

from backend.main import app
from backend.persistence.postgresql.routing_models import RoutingCableStorage, RoutingManualCableRoute
from backend.services.routing_manual_paths import chain_legs, validate_chain
from backend.services.routing_configuration import RoutingConfigurationError
from backend.services.routing_storage import edge_interval, host_segment, match_host, route_runs
from tests.unit import test_routing_manual as manual_support


class CableStorageTests(unittest.TestCase):
    def setUp(self):
        self.fixture = manual_support.ManualRouteTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.case, self.data = self.fixture.case, self.fixture.data
        self.review, self.planner = self.fixture.review, self.fixture.planner
        self.case.session.commit()
        for target, value in (
            ('backend.api.routing.session_factory', self.case.factory),
            ('backend.services.routing_cable_review.resolved_layout', self.data),
            ('backend.services.routing_cable_review.inventory_cables', self.fixture.cables),
        ):
            context = patch(target, return_value=value)
            context.start()
            self.addCleanup(context.stop)
        self.client = TestClient(app)
        self.base = f'/routing/layouts/{self.case.uid}'
        self.url = self.base + '/cable-storage/batch'
        self.targets = [g for g in self.review['groups'] if g['source_cabinet_uid'] == 'cab:801']
        self.edge = self.planner.edges[self.targets[0]['route']['load_ids'][0]]

    def payload(self, groups=None, **overrides):
        groups = self.targets if groups is None else groups
        payload = dict(scope='pilot', topology_revision=self.review['topology_revision'],
            groups=[dict(group_uid=g['uid'], expected_version=g.get('storage_assignment', {}).get('version'),
                         expected_manual_version=g['manual_version']) for g in groups],
            segment_id=self.edge['segment_id'], tier=1)
        payload.update(overrides)
        return payload

    def current(self):
        response = self.client.get(self.base + '/cable-review')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_save_reload_edit_remove_preserves_manual_chains_and_default_status(self):
        group = self.targets[0]
        points, _ = validate_chain(self.planner, group['source_cabinet_uid'], group['destination_cabinet_uid'], group['route']['load_ids'], True)
        manual = RoutingManualCableRoute(uid='keep-route', routing_layout_uid=self.case.uid,
            source_cabinet_uid=group['source_cabinet_uid'], destination_cabinet_uid=group['destination_cabinet_uid'], cable_type=group['cable_type'],
            start_tier=1, end_tier=1, legs=chain_legs(self.planner, points, group['route']['load_ids']),
            version='keep-version', revision=5, updated_by='existing-tech', notes='Keep my route')
        self.case.session.add(manual)
        self.case.session.commit()
        before = self.current()
        groups = [g for g in before['groups'] if g['source_cabinet_uid'] == 'cab:801']
        response = self.client.post(self.url, json=self.payload(groups))
        self.assertEqual(response.status_code, 200, response.text)
        after = self.current()
        for a, b in zip(before['groups'], after['groups']):
            self.assertEqual({k: v for k, v in b.items() if k != 'storage_assignment'}, a)
        selected = [g for g in after['groups'] if 'storage_assignment' in g]
        self.assertEqual(len(selected), 2)
        for g in selected:
            storage = g['storage_assignment']
            self.assertEqual(storage['status'], 'VALID')
            self.assertIsNone(storage['position_in'])
            self.assertIsNone(storage['extra_length_in'])
            self.assertEqual(storage['position_source'], 'UNSPECIFIED')
            self.assertNotIn('guide:', str(self.case.session.scalars(select(RoutingCableStorage)).first().owner_uid))
        host = host_segment(self.planner, self.edge['segment_id'], 1)
        match = match_host(before, self.planner, selected[0], host)
        offset = (match['covered_start_in'] + match['covered_end_in']) // 2 - host['start_in']
        edited = self.client.post(self.url, json=self.payload(selected, position_in=offset, extra_length_in=192, kind='U_TURN', notes='Measured extra, not planar length'))
        self.assertEqual(edited.status_code, 200, edited.text)
        selected = [g for g in edited.json()['review']['groups'] if 'storage_assignment' in g]
        self.assertTrue(all(g['storage_assignment']['extra_length_in'] == 192 and g['storage_assignment']['revision'] == 2 for g in selected))
        self.assertEqual(self.client.post(self.url, json=self.payload(groups)).status_code, 409)
        removed = self.client.post(self.url, json=self.payload(selected, remove=True))
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertFalse(any('storage_assignment' in g for g in self.current()['groups']))
        self.case.session.refresh(manual)
        self.assertEqual((manual.version, manual.revision, manual.updated_by, manual.notes), ('keep-version', 5, 'existing-tech', 'Keep my route'))
        self.assertEqual(manual.legs, chain_legs(self.planner, points, group['route']['load_ids']))

    def test_atomicity_route_membership_versions_and_permissions(self):
        other = next(g for g in self.review['groups'] if g not in self.targets)
        bad = self.payload([self.targets[0], other])
        self.assertEqual(self.client.post(self.url, json=bad).status_code, 422)
        self.assertFalse(self.case.session.scalars(select(RoutingCableStorage)).all())
        self.assertEqual(self.client.post(self.url, json=self.payload(), headers={'x-user-role': 'viewer'}).status_code, 403)
        stale = self.payload(); stale['topology_revision'] = 'old'
        self.assertEqual(self.client.post(self.url, json=stale).status_code, 409)
        stale = self.payload(); stale['groups'][1]['expected_manual_version'] = 'changed'
        self.assertEqual(self.client.post(self.url, json=stale).status_code, 409)
        self.assertFalse(self.case.session.scalars(select(RoutingCableStorage)).all())
        saved = self.client.post(self.url, json=self.payload()).json()['review']
        groups = [g for g in saved['groups'] if 'storage_assignment' in g]
        stale = self.payload(groups, extra_length_in=96); stale['groups'][1]['expected_version'] = None
        self.assertEqual(self.client.post(self.url, json=stale).status_code, 409)
        self.assertTrue(all(g['storage_assignment']['revision'] == 1 for g in self.current()['groups'] if 'storage_assignment' in g))

    def test_dimensions_tiers_and_actual_used_portion_are_validated(self):
        for field, values in (('position_in', (-1, 1.5, True, 2147483648)), ('extra_length_in', (-1, 1.5, True, 2147483648)), ('tier', (0, 4, True))):
            for value in values:
                with self.subTest(field=field, value=value):
                    payload = self.payload(); payload[field] = value
                    self.assertEqual(self.client.post(self.url, json=payload).status_code, 422)
        self.assertEqual(self.client.post(self.url, json=self.payload(position_in=100000)).status_code, 422)
        self.assertEqual(self.client.post(self.url, json=self.payload(tier=2)).status_code, 422)
        host = host_segment(self.planner, self.edge['segment_id'], 1)
        match = match_host(self.review, self.planner, self.targets[0], host)
        if match['covered_start_in'] > host['start_in']:
            self.assertEqual(self.client.post(self.url, json=self.payload(position_in=0)).status_code, 422)
        zero = self.client.post(self.url, json=self.payload(extra_length_in=0))
        self.assertEqual(zero.status_code, 200, zero.text)
        self.assertTrue(all(g['storage_assignment']['extra_length_in'] == 0 for g in zero.json()['review']['groups'] if 'storage_assignment' in g))

    def test_domain_host_survives_subdivision_and_retains_invalid_assignment(self):
        ids = self.fixture.detour()
        points, _ = validate_chain(self.planner, 'cab:801', 'cab:811', ids, True)
        group = self.fixture.group
        manual = RoutingManualCableRoute(uid='detour', routing_layout_uid=self.case.uid, source_cabinet_uid='cab:801', destination_cabinet_uid='cab:811',
            cable_type=group['cable_type'], start_tier=1, end_tier=1, legs=chain_legs(self.planner, points, ids), version='v1', revision=1, updated_by='tech', notes='North detour')
        self.case.session.add(manual); self.case.session.commit()
        self.review = self.current()
        selected = next(g for g in self.review['groups'] if g['uid'] == group['uid'])
        self.edge = next(self.planner.edges[eid] for eid in ids if self.planner.edges[eid]['edge_type'] == 'PASSAGE')
        saved = self.client.post(self.url, json=self.payload([selected], extra_length_in=96))
        self.assertEqual(saved.status_code, 200, saved.text)
        old = next(g for g in saved.json()['review']['groups'] if g['uid'] == group['uid'])['storage_assignment']
        self.data['segment_annotations'].append(dict(passage_band_uid=self.planner.span_by_id[self.edge['segment_id']]['passage_band_uid'], cross_route_uid=None,
            uid='split', tier=1, cable_classes=[], start_station_in=180, end_station_in=190, from_passage_band_uid=None, to_passage_band_uid=None, usable=True))
        current = next(g for g in self.current()['groups'] if g['uid'] == group['uid'])
        self.assertEqual(current['storage_assignment']['status'], 'VALID')
        self.assertEqual(current['storage_assignment']['version'], old['version'])
        self.assertGreater(len(current['storage_assignment']['segment_ids']), 1)
        self.data['segment_annotations'][-1]['usable'] = False
        current = next(g for g in self.current()['groups'] if g['uid'] == group['uid'])
        self.assertEqual(current['storage_assignment']['status'], 'NEEDS_REVIEW')
        self.assertEqual(current['storage_assignment']['extra_length_in'], 96)
        self.assertEqual(current['manual_version'], 'v1')
        self.assertIsNone(current['route'])
        self.assertEqual(current['route_source'], 'MANUAL')
        self.review = self.current()
        self.assertEqual(self.client.post(self.url, json=self.payload([current], remove=True)).status_code, 200)

    def test_indexed_inventory_routes_use_the_same_directed_domain_intervals(self):
        indexed = copy.deepcopy(self.review)
        edge_indices = {edge['id']: i for i, edge in enumerate(indexed['planning_segments'])}
        for group in indexed['groups']:
            route = group['route'] = copy.copy(group['route'])
            route['start'] = route['points'][0]
            route['edge_indices'] = [edge_indices[eid] for eid in route.pop('load_ids')]
            route.pop('points')
        for plain, encoded in zip(self.review['groups'], indexed['groups']):
            self.assertEqual(route_runs(self.review, self.planner, plain), route_runs(indexed, self.planner, encoded))
        kind, uid, lo, hi = edge_interval(self.planner, self.edge)
        self.assertIn(kind, ('PASSAGE', 'CROSS_ROUTE'))
        self.assertGreater(hi, lo)
        self.assertTrue(uid)

    def test_rack_tray_storage_uses_local_inches_and_keeps_reverse_direction(self):
        edge = dict(id='tray-edge', segment_id='tray-owner', source=(0, 382, 1), target=(96, 382, 1),
                    edge_type='RACK_TRAY', tier=1, planar_length_in=96)
        planner = SimpleNamespace(edges={'tray-edge': edge}, span_by_id={'tray-owner': dict(rack_tray_uid='tray-1181-1180')})
        group = dict(route=dict(points=[dict(x_in=96, y_in=382, tier=1)], load_ids=['tray-edge']))
        host = host_segment(planner, 'tray-owner', 1)
        self.assertEqual(host, dict(owner_kind='RACK_TRAY', owner_uid='tray-1181-1180', tier=1, start_in=0, end_in=96))
        match = match_host({}, planner, group, host, position=72)
        self.assertEqual(match['direction'], -1)
        self.assertEqual(match['load_ids'], ['tray-edge'])
        with self.assertRaises(RoutingConfigurationError):
            match_host({}, planner, group, host, position=72, direction=1)
