import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.main import app
from backend.services.routing_graph import derive_graph
from backend.services.routing_lbb01_rack_trays import RACK_TRAY_PAIRS, resolve_rack_trays
from backend.services.routing_manual_paths import chain_legs, resolve_legs, validate_chain
from backend.services.routing_pathfinding import preview_route
from backend.services.routing_planning import ReviewPlanner
from tests.unit import test_routing as support


class RackTrayTests(unittest.TestCase):
    def setUp(self):
        case = support.RoutingTests()
        case.setUp()
        self.addCleanup(case.tearDown)
        self.case = case
        case.configure_tiers((1, 2, 3), (1, 2, 3))
        data = case.data_now()
        data['cabinets'] = []
        for row in data['geometry']['cabinet_rows']:
            if not 33 <= row['row_number'] <= 48:
                continue
            start, end = row['cabinet_number_start'], row['cabinet_number_end']
            for number in range(start, end + 1):
                uid = f'rack:{number}'
                row['existing_cabinet_uids'].append(uid)
                column = number - start if row['position_in_pair'] == 'A' else end - number
                data['cabinets'].append(dict(cabinet_uid=uid, cabinet_id=str(number), data_hall_id='DH1-3', source_col=column))
        data['rack_trays'] = resolve_rack_trays(data)
        self.data = data

    def test_all_confirmed_links_connect_on_tier_one_and_round_trip(self):
        data = self.data
        self.assertEqual([(int(tray['source']['cabinet_id']), int(tray['target']['cabinet_id'])) for tray in data['rack_trays']], list(RACK_TRAY_PAIRS))
        graph = derive_graph(data)
        jumpers = [edge for edge in graph.edges if edge.edge_type == 'VERTICAL' and edge.label and edge.label.endswith(' jumper')]
        self.assertEqual(len(jumpers), 40)
        self.assertEqual({(edge.lower_tier, edge.upper_tier) for edge in jumpers}, {(1, 2), (2, 3)})
        planner = ReviewPlanner(data, [c['cabinet_uid'] for c in data['cabinets']])
        for tray in data['rack_trays']:
            a, b = tray['source']['cabinet_uid'], tray['target']['cabinet_uid']
            route = planner.route(a, b)
            self.assertEqual(route['load_ids'], [tray['uid']])
            self.assertEqual((route['planar_length_in'], route['vertical_transition_count']), (96, 0))
            points, _ = validate_chain(planner, a, b, route['load_ids'], complete=True)
            saved = chain_legs(planner, points, route['load_ids'])
            self.assertEqual(resolve_legs(planner, a, b, saved)['load_ids'], route['load_ids'])
            self.assertNotIn(tray['uid'], planner.route(a, b, 2, 2)['load_ids'])
            # Force this physical span to exercise jumping from the upper tiers.
            via_tray = planner.shortest(planner.endpoint(a, 3), planner.endpoint(b, 2),
                allow_edge=lambda edge: edge['id'] == tray['uid'] or edge['edge_type'] == 'VERTICAL')
            self.assertIn(tray['uid'], via_tray['load_ids'])
            self.assertEqual((via_tray['planar_length_in'], via_tray['vertical_transition_count']), (96, 3))
            points, _ = validate_chain(planner, a, b, via_tray['load_ids'], complete=True, start_tier=3, end_tier=2)
            saved = chain_legs(planner, points, via_tray['load_ids'])
            self.assertEqual(resolve_legs(planner, a, b, saved, 3, 2)['load_ids'], via_tray['load_ids'])
            preview = preview_route(graph.model_copy(update={'edges': [edge for edge in graph.edges if edge.id in via_tray['load_ids']]}), data,
                via_tray['points'][0]['node_id'], via_tray['points'][-1]['node_id'])
            self.assertEqual(len(preview.vertical_opening_labels), 3)
            self.assertIn(tray['label'], preview.steps[2])
        lengths = {}
        for edge in graph.edges:
            if edge.edge_type == 'CROSS_ROUTE':
                key = edge.cross_route_uid, edge.tier, edge.cross_route_passage_band_uids or self.passage_pair(graph, edge)
                lengths[key] = lengths.get(key, 0) + edge.planar_length_in
        original = derive_graph({**data, 'rack_trays': []})
        self.assertEqual(lengths, {(e.cross_route_uid, e.tier, self.passage_pair(original, e)): e.planar_length_in
                                   for e in original.edges if e.edge_type == 'CROSS_ROUTE'})
        first = data['rack_trays'][0]
        tier_two = next(t for t in data['cross_route_tiers'] if t['tier'] == 2 and t['cross_route_uid'] == first['source']['cross_route_uid'])
        tier_two['enabled'] = False
        gap_graph = derive_graph(data)
        self.assertIn(first['uid'], {edge.id for edge in gap_graph.edges})
        self.assertFalse(any(edge.label == f"Rack {first['source']['cabinet_id']} jumper" for edge in gap_graph.edges))
        tier = next(t for t in data['cross_route_tiers'] if t['tier'] == 1 and t['cross_route_uid'] == first['source']['cross_route_uid'])
        tier['enabled'] = False
        self.assertNotIn(first['uid'], {edge.id for edge in derive_graph(data).edges})

    def test_map_graph_endpoint_uses_resolved_rack_trays(self):
        case = self.case
        case.session.commit()
        with patch('backend.api.routing.session_factory', return_value=case.factory), \
             patch('backend.api.routing.config.resolved_layout', return_value=self.data):
            with TestClient(app) as client:
                response = client.get(f'/routing/layouts/{case.uid}/graph')
        self.assertEqual(response.status_code, 200, response.text)
        edges = response.json()['edges']
        self.assertIn('rack-tray:1181:1180', {edge['id'] for edge in edges if edge['edge_type'] == 'RACK_TRAY'})
        self.assertTrue(any(edge['label'] == 'Rack 1181 jumper' and edge['upper_tier'] == 3 for edge in edges))

    @staticmethod
    def passage_pair(graph, edge):
        nodes = {node.id: node for node in graph.nodes}
        return nodes[edge.source_node_id].passage_band_uid, nodes[edge.target_node_id].passage_band_uid
