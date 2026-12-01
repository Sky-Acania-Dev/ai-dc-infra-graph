import copy
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.main import app
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql import routing_models as routing_db
from backend.schemas.routing import GraphEdge, GraphNode, RoutingGraph, VerticalTransitionInput, BandInput
from backend.services import routing_configuration as config
from backend.services.routing_geometry import resolve_geometry, format_inches
from backend.services.routing_graph import derive_graph
from backend.services.routing_pathfinding import preview_route, NoRoutingPath


@compiles(JSONB, 'sqlite')
def sqlite_jsonb(element, compiler, **kw):
    return 'JSON'


class RoutingTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        event.listen(self.engine, 'connect', lambda connection, _: connection.execute('PRAGMA foreign_keys=ON'))
        tables = [db.Project.__table__, db.Building.__table__, db.Room.__table__, db.Cabinet.__table__]
        tables += [t for t in db.Base.metadata.sorted_tables if t.name.startswith('routing_')]
        db.Base.metadata.create_all(self.engine, tables=tables)
        self.factory = sessionmaker(bind=self.engine, expire_on_commit=False, autoflush=False)
        self.session = self.factory()
        self.session.add(db.Project(uid='LBB01'))
        self.session.flush()
        self.session.add(db.Building(uid='LBB01:A', project_uid='LBB01', building_id='A'))
        self.session.flush()
        self.session.add_all([db.Room(uid=f'LBB01:A:DH1-{i}', project_uid='LBB01', building_uid='LBB01:A', room_id=f'DH1-{i}') for i in range(1, 6)])
        self.session.flush()
        self.data = config.initialize_lbb01(self.session)
        self.uid = self.data['layout']['uid']

    def tearDown(self):
        self.session.close()
        self.engine.dispose()

    def save(self, resource, values, uid=None):
        return config.save_resource(self.session, self.uid, resource, values, uid)

    def data_now(self):
        return config.resolved_layout(self.session, self.uid)

    def test_section_cardinal_direction_validation(self):
        north = next(b['uid'] for b in self.data['bands'] if b['code'] == 'NORTH')
        central = next(b['uid'] for b in self.data['bands'] if b['code'] == 'CENTRAL')
        self.assertEqual(self.data['layout']['longitudinal_direction'], 'EAST')
        with self.assertRaises(ValidationError):
            self.save('segment-annotations', {'passage_band_uid': north, 'start_station_in': 0, 'end_station_in': 108, 'section_inner_direction': 'EAST'})
        with self.assertRaises(config.RoutingConfigurationError):
            self.save('segment-annotations', {'passage_band_uid': central, 'start_station_in': 0, 'end_station_in': 108, 'section_inner_direction': 'NORTH'})

    def test_placement_cable_api_preserves_manual_membership_and_scope(self):
        self.session.commit()
        with patch('backend.api.routing.session_factory', return_value=self.factory):
            client = TestClient(app)
            base = f'/routing/layouts/{self.uid}'
            client.post(base + '/passage-tiers', json={'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'BASKET_TRAY'})
            parent = client.post(base + '/segment-annotations', json={'passage_band_uid': self.north(), 'start_station_in': 0, 'end_station_in': 108}).json()
            placement = client.post(base + '/bundle-placements', json={'segment_annotation_uid': parent['uid'], 'tier': 1, 'label': 'LC x 100, 021-031'}).json()
            path = base + '/bundle-placements/' + placement['uid'] + '/cables'
            response = client.get(path, headers={'x-user-role': 'viewer'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['cables'], [])
            self.assertEqual(response.json()['summary'], [])
            self.assertEqual(client.get(base + '/bundle-placements/missing/cables').status_code, 404)

    def configure_tiers(self, tiers=(1, 2, 3), cross_tiers=(1, 2, 3)):
        for band in self.data['bands']:
            if band['kind'] == 'PASSAGE':
                for tier in tiers:
                    self.session.add(routing_db.RoutingPassageTier(uid=f"pt:{band['uid']}:{tier}", routing_layout_uid=self.uid,
                                                                  passage_band_uid=band['uid'], tier=tier, pathway_type='LADDER_RACK'))
        # Cover row and gap routes without assuming every route has every tier.
        for route in self.data['cross_routes']:
            for tier in cross_tiers:
                self.session.add(routing_db.RoutingCrossRouteTier(uid=f"ct:{route['uid']}:{tier}", routing_layout_uid=self.uid,
                                                                  cross_route_uid=route['uid'], tier=tier, pathway_type='BASKET_TRAY'))
        self.session.flush()
        config.validate_layout(self.session, self.uid)

    def north(self):
        return next(b for b in self.data['bands'] if b['code'] == 'NORTH')['uid']

    def passage_id(self, tier, station=0):
        return f'passage:{self.north()}:station:{station}:tier:{tier}'

    def test_initializer_idempotent_and_confirmed_rows(self):
        again = config.initialize_lbb01(self.session)
        self.assertEqual(self.data, again)
        self.assertEqual(len(again['sections']), 5)
        self.assertEqual(len(again['row_pairs']), 80)
        self.assertEqual(len(again['cabinet_rows']), 160)
        self.assertEqual(len(again['cross_routes']), 164)
        self.assertEqual(len([r for r in again['cross_routes'] if r['kind'] == 'SECTION_GAP']), 4)
        self.assertEqual(again['passage_tiers'], [])
        self.assertEqual(again['cross_route_tiers'], [])
        self.assertEqual(again['vertical_transitions'], [])
        self.assertEqual(again['bundle_placements'], [])
        fields = {b['uid']: b['code'] for b in again['bands']}
        for row in again['geometry']['cabinet_rows']:
            self.assertEqual(row['cabinet_number_end'] - row['cabinet_number_start'] + 1, 10)
            self.assertEqual(row['cabinet_number_start'] >= 801, fields[row['row_field_band_uid']] == 'NORTH_FIELD')

    def test_row_and_passage_names_use_explicit_pair_order(self):
        from backend.services.routing_geometry import passage_span_label
        rows = self.data['geometry']['cabinet_rows']
        self.assertEqual(next(r['display_name'] for r in rows if r['cabinet_number_start'] == 21), 'Row 3')
        self.assertEqual(next(r['display_name'] for r in rows if r['cabinet_number_start'] == 821), 'Row 3')
        self.assertEqual(next(r['display_name'] for r in rows if r['cabinet_number_start'] == 161), 'Row 17')
        self.assertEqual(passage_span_label(self.data['geometry'], self.north(), 108, 276), 'North R1–2')
        self.assertEqual(passage_span_label(self.data['geometry'], self.north(), 108, 372), 'North R1–3')
        data = copy.deepcopy(self.data)
        for row in data['cabinet_rows']:
            row['name'] = 'Arbitrary inventory reference'
        self.assertEqual([r['row_number'] for r in resolve_geometry(data)['cabinet_rows']], [r['row_number'] for r in rows])

    def test_elevations_are_nullable_integer_inches_and_do_not_change_planar_routing(self):
        a = self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK', 'elevation_in': 120})
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 2, 'pathway_type': 'BASKET_TRAY', 'elevation_in': 144})
        self.save('vertical-transitions', {'passage_band_uid': self.north(), 'station_in': 100, 'lower_tier': 1, 'upper_tier': 2})
        data = self.data_now()
        result = preview_route(derive_graph(data), data, self.passage_id(1), self.passage_id(2))
        self.assertEqual(result.planar_length_in, 200)
        self.assertEqual(result.vertical_transition_count, 1)
        self.assertEqual({e.elevation_in for e in result.edges if e.edge_type == 'PASSAGE'}, {120, 144})
        self.assertTrue(all(e.planar_length_in == 0 for e in result.edges if e.edge_type == 'VERTICAL'))
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('passage-tiers', {'elevation_in': 160}, a['uid'])
        self.save('passage-tiers', {'elevation_in': None}, a['uid'])
        self.assertIsNone(next(t['elevation_in'] for t in self.data_now()['passage_tiers'] if t['uid'] == a['uid']))

    def test_bundle_placement_requires_configured_tier_and_retains_ordinal_positions(self):
        parent = self.save('segment-annotations', {'passage_band_uid': self.north(), 'start_station_in': 108, 'end_station_in': 276,
            'section_reference': 'Inner = toward CENTRAL; viewed along increasing rows'})
        values = {'segment_annotation_uid': parent['uid'], 'tier': 1, 'layer': 1, 'position': 1, 'label': 'LC bundle', 'cable_class': 'LC'}
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('bundle-placements', values)
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        item = self.save('bundle-placements', values)
        self.assertEqual(self.data_now()['bundle_placements'][0]['resolved_label'], 'LC bundle')
        self.assertEqual((item['layer'], item['position']), (1, 1))
        self.assertTrue(any(e.cable_classes == ['LC'] for e in derive_graph(self.data_now()).edges))
        with self.assertRaises(IntegrityError), self.session.begin_nested():
            self.save('bundle-placements', {**values, 'label': 'Another bundle'})
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('segment-annotations', {'usable': False}, parent['uid'])
        config.delete_resource(self.session, self.uid, 'segment-annotations', parent['uid'])
        self.assertEqual(self.data_now()['bundle_placements'], [])

    def test_bundle_group_references_are_scoped_and_unresolved_sources_remain_identifiable(self):
        db.User.__table__.create(self.engine)
        db.EntityGroup.__table__.create(self.engine)
        self.session.add(db.EntityGroup(uid='group-lc', project_uid='LBB01', entity_type='cable', name='LC group'))
        self.session.flush()
        parent = self.save('segment-annotations', {'passage_band_uid': self.north(), 'start_station_in': 108, 'end_station_in': 276})
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        item = self.save('bundle-placements', {'segment_annotation_uid': parent['uid'], 'tier': 1, 'layer': 1, 'position': 1,
            'source_kind': 'GROUP', 'source_uid': 'group-lc'})
        self.assertEqual(self.data_now()['bundle_placements'][0]['resolved_label'], 'LC group')
        self.session.delete(self.session.get(db.EntityGroup, 'group-lc'))
        self.session.flush()
        unresolved = self.data_now()['bundle_placements'][0]
        self.assertFalse(unresolved['source_available'])
        self.assertEqual(unresolved['source_uid'], item['source_uid'])
        self.save('bundle-placements', {'enabled': False}, item['uid'])
        self.assertFalse(self.data_now()['bundle_placements'][0]['enabled'])
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('bundle-placements', {'source_uid': 'foreign-unknown'}, item['uid'])

    def test_tier_and_bundle_api_validation(self):
        self.session.commit()
        with patch('backend.api.routing.session_factory', return_value=self.factory):
            client = TestClient(app)
            base = f'/routing/layouts/{self.uid}'
            values = {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'}
            for height in (-1, 120.5, '120'):
                self.assertEqual(client.post(base + '/passage-tiers', json={**values, 'elevation_in': height}).status_code, 422)
            tier = client.post(base + '/passage-tiers', json={**values, 'elevation_in': 120}).json()
            parent = client.post(base + '/segment-annotations', json={'passage_band_uid': self.north(), 'start_station_in': 108, 'end_station_in': 276}).json()
            placement = {'segment_annotation_uid': parent['uid'], 'tier': 1, 'layer': 1, 'position': 1, 'label': 'MPO bundle', 'cable_class': 'MPO'}
            for invalid in ({'layer': 0}, {'position': 0}, {'tier': 2}, {'segment_annotation_uid': 'foreign'}, {'cable_class': 'UNKNOWN'}):
                self.assertEqual(client.post(base + '/bundle-placements', json={**placement, **invalid}).status_code, 422)
            self.assertEqual(client.post(base + '/bundle-placements', json=placement, headers={'x-user-role': 'viewer'}).status_code, 403)
            saved = client.post(base + '/bundle-placements', json=placement)
            self.assertEqual(saved.status_code, 200, saved.text)
            uid = saved.json()['uid']
            self.assertEqual(client.patch(base + '/bundle-placements/' + uid, json={'position': 2}).status_code, 200)
            self.assertEqual(client.patch(base + '/passage-tiers/' + tier['uid'], json={'enabled': False}).status_code, 422)
            self.assertEqual(client.delete(base + '/bundle-placements/' + uid).status_code, 204)

    def test_module_and_alternating_row_centers(self):
        layout = self.data['layout']
        self.assertEqual([layout[k] for k in ('cabinet_row_depth_in', 'hot_aisle_clear_in', 'cold_aisle_clear_in', 'row_pair_module_in')], [24, 96, 120, 264])
        self.assertEqual(24 + 96 + 24 + 120, 264)
        rows = [r for r in self.data['geometry']['cabinet_rows'] if r['cabinet_number_start'] <= 160]
        centers = sorted(r['center_in'] for r in rows)
        self.assertEqual([b - a for a, b in zip(centers, centers[1:])], [120, 144] * 7 + [120])
        for pair in self.data['geometry']['row_pairs']:
            self.assertEqual(pair['hot_aisle_end_in'] - pair['hot_aisle_start_in'], 96)

    def test_resolved_inventory_uses_section_room_and_existing_map_coordinates(self):
        self.session.add(db.Room(uid='LBB01:A:DH2', project_uid='LBB01', building_uid='LBB01:A', room_id='DH2'))
        self.session.flush()
        self.session.add_all([
            db.Cabinet(uid='rack:001', project_uid='LBB01', building_uid='LBB01:A', room_uid='LBB01:A:DH1-1', cabinet_id='001', category='RES', source_row=9, source_col=7),
            db.Cabinet(uid='rack:010', project_uid='LBB01', building_uid='LBB01:A', room_uid='LBB01:A:DH1-1', cabinet_id='010', category='RES', source_row=9, source_col=16),
            db.Cabinet(uid='other-hall:001', project_uid='LBB01', building_uid='LBB01:A', room_uid='LBB01:A:DH2', cabinet_id='001'),
            db.Cabinet(uid='wrong-section:001', project_uid='LBB01', building_uid='LBB01:A', room_uid='LBB01:A:DH1-2', cabinet_id='001'),
        ])
        self.session.flush()
        data = self.data_now()
        row = next(r for r in data['geometry']['cabinet_rows'] if r['cabinet_number_start'] == 1)
        self.assertEqual(row['existing_cabinet_uids'], ['rack:001', 'rack:010'])
        self.assertEqual([c['cabinet_uid'] for c in data['cabinets']], ['rack:001', 'rack:010'])
        self.assertEqual([c['source_col'] for c in data['cabinets']], [7, 16])
        self.assertEqual([c['data_hall_id'] for c in data['cabinets']], ['DH1-1', 'DH1-1'])
        self.assertEqual([s['data_hall_id'] for s in data['geometry']['sections']], [f'DH1-{i}' for i in range(1, 6)])
        self.assertEqual(data, self.data_now())

    def test_transverse_dimensions_and_formatter(self):
        geometry = self.data['geometry']
        self.assertEqual(geometry['total_width_in'], 788)
        bands = sorted(geometry['bands'], key=lambda b: b['ordinal'])
        self.assertEqual([b['start_in'] for b in bands], [0, 34, 370, 394, 754])
        self.assertEqual([b['center_in'] for b in bands if b['kind'] == 'PASSAGE'], [17, 382, 771])
        for value, formatted in [(24, '2\'-0"'), (34, '2\'-10"'), (96, '8\'-0"'), (120, '10\'-0"'), (264, '22\'-0"'), (336, '28\'-0"'), (360, '30\'-0"'), (788, '65\'-8"')]:
            self.assertEqual(format_inches(value), formatted)
        self.assertTrue(all(r['width_in'] == 24 for r in geometry['cross_routes']))

    def test_sections_parallel_sides_and_empty_sections(self):
        geometry = self.data['geometry']
        self.assertEqual(geometry['module_end_in'], 40 * 264 + 4 * 120)
        self.assertEqual(len(geometry['gaps']), 4)
        self.assertTrue(all(g['end_in'] - g['start_in'] == 120 for g in geometry['gaps']))
        north = next(b['uid'] for b in self.data['bands'] if b['code'] == 'NORTH_FIELD')
        pairs = sorted((p for p in geometry['row_pairs'] if p['row_field_band_uid'] == north), key=lambda p: p['start_in'])
        spacings = [b['hot_aisle_start_in'] - a['hot_aisle_start_in'] for a, b in zip(pairs, pairs[1:])]
        self.assertEqual(spacings.count(384), 4)
        self.assertEqual(spacings.count(264), 35)
        self.assertEqual(sorted(g['center_in'] for g in geometry['gaps']), [2172, 4404, 6636, 8868])
        data = copy.deepcopy(self.data)
        data['row_pairs'] = []
        data['cabinet_rows'] = []
        data['cross_routes'] = [r for r in data['cross_routes'] if r['kind'] == 'SECTION_GAP']
        empty = resolve_geometry(data)
        self.assertEqual([g['center_in'] for g in empty['gaps']], [60, 180, 300, 420])
        self.assertEqual(empty['module_end_in'], 480)

    def test_cold_routes_are_adjacent_not_hot(self):
        rows = {r['uid']: r for r in self.data['geometry']['cabinet_rows']}
        for route in self.data['geometry']['cross_routes']:
            if route['kind'] != 'CABINET_COLD_AISLE':
                continue
            row = rows[route['cabinet_row_uid']]
            if row['position_in_pair'] == 'A':
                self.assertEqual(route['end_in'], row['start_in'])
            else:
                self.assertEqual(route['start_in'], row['end_in'])
            self.assertNotEqual(route['station_in'], row['center_in'])
        self.assertEqual(len(rows), len([r for r in self.data['cross_routes'] if r['cabinet_row_uid']]))

    def test_manual_station_is_preserved_and_derived_moves(self):
        gaps = sorted((r for r in self.data['geometry']['cross_routes'] if r['kind'] == 'SECTION_GAP'), key=lambda r: r['station_in'])
        self.save('cross-routes', {'station_source': 'FIELD_MEASURED', 'manual_station_in': gaps[1]['station_in'] + 1}, gaps[1]['uid'])
        self.session.get(routing_db.RoutingLayout, self.uid).section_extra_gap_in += 2
        self.session.flush()
        updated = self.data_now()['geometry']['cross_routes']
        self.assertEqual(next(r for r in updated if r['uid'] == gaps[0]['uid'])['station_in'], gaps[0]['station_in'] + 1)
        self.assertEqual(next(r for r in updated if r['uid'] == gaps[1]['uid'])['station_in'], gaps[1]['station_in'] + 1)

    def test_schema_vertical_validation_and_strict_inches(self):
        for low, high in ((1, 2), (2, 3)):
            VerticalTransitionInput(passage_band_uid='n', station_in=0, lower_tier=low, upper_tier=high)
        for low, high in ((1, 3), (0, 1), (3, 4)):
            with self.assertRaises(ValidationError):
                VerticalTransitionInput(passage_band_uid='n', station_in=0, lower_tier=low, upper_tier=high)
        for width in (34.0, '34', 0, -2, 35):
            with self.assertRaises(ValidationError):
                BandInput(ordinal=0, kind='PASSAGE', code='NORTH', width_in=width)

    def test_no_tiers_no_graph(self):
        self.assertEqual(derive_graph(self.data).nodes, [])
        self.assertEqual(derive_graph(self.data).edges, [])

    def test_configurable_dimensions_and_initializer_preserves_configuration(self):
        band = next(b for b in self.data['bands'] if b['code'] == 'NORTH')
        self.save('bands', {'width_in': 36}, band['uid'])
        data = config.initialize_lbb01(self.session)
        self.assertEqual(next(b for b in data['geometry']['bands'] if b['code'] == 'NORTH')['center_in'], 18)
        self.assertEqual(data['geometry']['total_width_in'], 790)
        config.update_layout(self.session, self.uid, {'hot_aisle_clear_in': 98})
        self.assertEqual(self.data_now()['layout']['row_pair_module_in'], 266)
        with self.assertRaises(config.RoutingConfigurationError):
            config.update_layout(self.session, self.uid, {'hot_aisle_clear_in': '98'})

    def test_hot_side_manual_placement_rejected(self):
        route = next(r for r in self.data['geometry']['cross_routes'] if r['cabinet_row_uid'] and r['station_in'] == 108)
        with self.assertRaisesRegex(config.RoutingConfigurationError, 'envelope'):
            with self.session.begin_nested():
                self.save('cross-routes', {'station_source': 'MANUAL', 'manual_station_in': 192}, route['uid'])

    def test_duplicate_pair_position_and_tier_constraints(self):
        pair = self.data['row_pairs'][0]
        with self.assertRaises(IntegrityError):
            with self.session.begin_nested():
                self.save('row-pairs', {key: pair[key] for key in ('routing_section_uid', 'row_field_band_uid', 'ordinal_in_section')})
        row = self.data['cabinet_rows'][0]
        with self.assertRaises(IntegrityError):
            with self.session.begin_nested():
                self.save('cabinet-rows', {'row_pair_uid': row['row_pair_uid'], 'position_in_pair': row['position_in_pair'], 'name': 'Duplicate'})
        route = self.data['cross_routes'][0]
        self.save('cross-route-tiers', {'cross_route_uid': route['uid'], 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        with self.assertRaises(IntegrityError):
            with self.session.begin_nested():
                self.save('cross-route-tiers', {'cross_route_uid': route['uid'], 'tier': 1, 'pathway_type': 'BASKET_TRAY'})

    def test_cross_layout_references_and_row_field_opening_rejected(self):
        self.session.add(db.Room(uid='LBB01:A:DH2', project_uid='LBB01', building_uid='LBB01:A', room_id='DH2'))
        self.session.flush()
        other = config.create_layout(self.session, {'room_uid': 'LBB01:A:DH2', 'physical_hall_code': 'DH2'})
        with self.assertRaisesRegex(config.RoutingConfigurationError, 'this layout'):
            with self.session.begin_nested():
                config.save_resource(self.session, other.uid, 'passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        field = next(b for b in self.data['bands'] if b['kind'] == 'ROW_FIELD')
        with self.assertRaisesRegex(config.RoutingConfigurationError, 'PASSAGE band'):
            with self.session.begin_nested():
                self.save('vertical-transitions', {'passage_band_uid': field['uid'], 'station_in': 100, 'lower_tier': 1, 'upper_tier': 2})

    def test_pair_and_row_crud_maintains_association_and_cascade(self):
        section = next(s for s in self.data['sections'] if s['ordinal'] == 1)
        field = next(b for b in self.data['bands'] if b['code'] == 'NORTH_FIELD')
        pair = self.save('row-pairs', {'routing_section_uid': section['uid'], 'row_field_band_uid': field['uid'], 'ordinal_in_section': 9})
        row = self.save('cabinet-rows', {'row_pair_uid': pair['uid'], 'position_in_pair': 'A', 'name': 'Configured spare row'})
        route = next(r for r in self.data_now()['cross_routes'] if r['cabinet_row_uid'] == row['uid'])
        self.assertEqual(route['kind'], 'CABINET_COLD_AISLE')
        config.delete_resource(self.session, self.uid, 'row-pairs', pair['uid'])
        self.assertFalse(any(r['uid'] == row['uid'] for r in self.data_now()['cabinet_rows']))
        self.assertFalse(any(r['uid'] == route['uid'] for r in self.data_now()['cross_routes']))

    def test_graph_lengths_order_junctions_determinism_and_continuity(self):
        self.configure_tiers(tiers=(1,), cross_tiers=(1,))
        data = self.data_now()
        graph = derive_graph(data)
        self.assertEqual(graph, derive_graph(data))
        reverse = copy.deepcopy(data)
        for key in config.RESOURCES:
            reverse[key.replace('-', '_')].reverse()
        self.assertEqual(graph, derive_graph(reverse))
        self.assertEqual({e.planar_length_in for e in graph.edges if e.edge_type == 'CROSS_ROUTE'}, {365, 389})
        self.assertEqual(len([e for e in graph.edges if e.edge_type == 'CROSS_ROUTE']), 160 + 4 * 2)
        self.assertFalse(any(e.edge_type == 'JUNCTION' for e in graph.edges))
        self.assertEqual(len(graph.nodes), len({(n.x_in, n.y_in, n.tier) for n in graph.nodes}))
        nodes = {n.id: n for n in graph.nodes}
        for edge in graph.edges:
            if edge.edge_type == 'PASSAGE':
                self.assertLess(nodes[edge.source_node_id].x_in, nodes[edge.target_node_id].x_in)
                self.assertEqual(edge.planar_length_in, nodes[edge.target_node_id].x_in - nodes[edge.source_node_id].x_in)
        for band in (b for b in data['bands'] if b['kind'] == 'PASSAGE'):
            start = f"passage:{band['uid']}:station:0:tier:1"
            end = f"passage:{band['uid']}:station:{data['geometry']['hall_length_in']}:tier:1"
            result = preview_route(graph, data, start, end)
            self.assertEqual(result.planar_length_in, data['geometry']['hall_length_in'])
            self.assertEqual(len(result.steps), 1)

    def test_graph_segment_dimensions_follow_domain_widths_and_survive_preview(self):
        self.configure_tiers(tiers=(1,), cross_tiers=(1,))
        data = self.data_now()
        graph = derive_graph(data)
        for edge in graph.edges:
            if edge.edge_type == 'CROSS_ROUTE':
                self.assertEqual(edge.width_in, 24)
                self.assertIn(edge.planar_length_in, (365, 389))
            elif edge.edge_type == 'PASSAGE':
                self.assertEqual(edge.width_in, 24 if edge.passage_code == 'CENTRAL' else 34)
            else:
                self.assertIsNone(edge.width_in)
        route = next(r for r in data['cross_routes'] if r['kind'] == 'SECTION_GAP')
        self.save('cross-routes', {'width_in': 30}, route['uid'])
        self.save('bands', {'width_in': 36}, self.north())
        updated = self.data_now()
        graph = derive_graph(updated)
        cross_edges = [e for e in graph.edges if e.cross_route_uid == route['uid'] and e.edge_type == 'CROSS_ROUTE']
        self.assertEqual({e.width_in for e in cross_edges}, {30})
        self.assertEqual({e.planar_length_in for e in cross_edges}, {366, 389})
        preview = preview_route(graph, updated, self.passage_id(1), self.passage_id(1, updated['geometry']['hall_length_in']))
        self.assertEqual({e.width_in for e in preview.edges}, {36})
        self.assertEqual(preview.planar_length_in, updated['geometry']['hall_length_in'])
        self.assertEqual(preview.model_dump()['edges'][0]['width_in'], 36)

    def test_missing_middle_tier_does_not_invent_connection(self):
        self.configure_tiers(tiers=(1,), cross_tiers=(2,))
        graph = derive_graph(self.data_now())
        self.assertFalse(any(e.edge_type in ('CROSS_ROUTE', 'JUNCTION') for e in graph.edges))
        data = self.data_now()
        data['cross_route_tiers'] = [{**t, 'tier': 1} for t in data['cross_route_tiers']]
        central = next(b for b in data['bands'] if b['code'] == 'CENTRAL')['uid']
        data['passage_tiers'] = [t for t in data['passage_tiers'] if t['passage_band_uid'] != central]
        graph = derive_graph(data)
        self.assertFalse(any(e.edge_type == 'CROSS_ROUTE' for e in graph.edges))

    def test_openings_are_required_and_distinct(self):
        self.configure_tiers(tiers=(1, 2, 3), cross_tiers=())
        data = self.data_now()
        with self.assertRaises(NoRoutingPath):
            preview_route(derive_graph(data), data, self.passage_id(1), self.passage_id(2))
        first = self.save('vertical-transitions', {'passage_band_uid': self.north(), 'station_in': 100, 'lower_tier': 1, 'upper_tier': 2, 'label': 'VT-N-01'})
        data = self.data_now()
        result = preview_route(derive_graph(data), data, self.passage_id(1), self.passage_id(2))
        self.assertEqual(result.vertical_transition_count, 1)
        self.assertEqual(result.planar_length_in, 200)
        self.assertEqual(result.length_label, 'Planar pathway length')
        self.assertEqual(result.vertical_opening_labels, ['VT-N-01'])
        self.assertTrue(any('Tier 1 to Tier 2' in step for step in result.steps))
        self.assertTrue(all(e.planar_length_in == 0 for e in result.edges if e.edge_type == 'VERTICAL'))
        with self.assertRaises(NoRoutingPath):
            preview_route(derive_graph(data), data, self.passage_id(1), self.passage_id(3))
        self.save('vertical-transitions', {'passage_band_uid': self.north(), 'station_in': 100, 'lower_tier': 2, 'upper_tier': 3, 'label': 'VT-N-02'})
        data = self.data_now()
        self.assertEqual(len([e for e in derive_graph(data).edges if e.edge_type == 'VERTICAL']), 2)
        result = preview_route(derive_graph(data), data, self.passage_id(3), self.passage_id(1))
        self.assertEqual(result.vertical_transition_count, 2)
        self.save('vertical-transitions', {'enabled': False}, first['uid'])
        data = self.data_now()
        with self.assertRaises(NoRoutingPath):
            preview_route(derive_graph(data), data, self.passage_id(1), self.passage_id(2))

    def test_disabled_row_removes_only_its_pathways(self):
        self.configure_tiers(tiers=(1,), cross_tiers=(1,))
        row = self.data['cabinet_rows'][0]
        route = next(r for r in self.data['cross_routes'] if r['cabinet_row_uid'] == row['uid'])
        self.save('cabinet-rows', {'enabled': False}, row['uid'])
        self.assertFalse(any(e.cross_route_uid == route['uid'] for e in derive_graph(self.data_now()).edges))

    def test_manual_unusable_interval_splits_passage_and_prevents_routing(self):
        self.configure_tiers(tiers=(1, 2), cross_tiers=())
        annotation = self.save('segment-annotations', {'passage_band_uid': self.north(), 'start_station_in': 50,
            'end_station_in': 150, 'tier': 1, 'usable': False, 'notes': 'Physical obstruction'})
        data = self.data_now()
        graph = derive_graph(data)
        blocked = [e for e in graph.edges if not e.usable]
        self.assertEqual(len(blocked), 1)
        self.assertEqual(blocked[0].planar_length_in, 100)
        self.assertEqual(blocked[0].width_in, 34)
        self.assertEqual(graph, derive_graph(data))
        with self.assertRaises(NoRoutingPath):
            preview_route(graph, data, self.passage_id(1), self.passage_id(1, data['geometry']['hall_length_in']))
        self.assertTrue(preview_route(graph, data, self.passage_id(2), self.passage_id(2, data['geometry']['hall_length_in'])).edges)
        self.save('segment-annotations', {'usable': True}, annotation['uid'])
        data = self.data_now()
        self.assertTrue(preview_route(derive_graph(data), data, self.passage_id(1), self.passage_id(1, data['geometry']['hall_length_in'])).edges)

    def test_segment_markings_are_empty_by_default_and_do_not_create_tiers(self):
        self.assertEqual(self.data['segment_annotations'], [])
        route = next(r for r in self.data['cross_routes'] if r['kind'] == 'SECTION_GAP')
        passages = sorted((b for b in self.data['bands'] if b['kind'] == 'PASSAGE'), key=lambda b: b['ordinal'])
        item = self.save('segment-annotations', {'cross_route_uid': route['uid'], 'from_passage_band_uid': passages[0]['uid'],
            'to_passage_band_uid': passages[1]['uid'], 'cable_classes': ['LC', 'CAT6', 'LC']})
        self.assertEqual(item['cable_classes'], ['CAT6', 'LC'])
        self.assertEqual(derive_graph(self.data_now()).edges, [])
        self.configure_tiers(tiers=(1,), cross_tiers=(1,))
        marked = [e for e in derive_graph(self.data_now()).edges if e.cable_classes]
        self.assertEqual(len(marked), 1)
        self.assertEqual(marked[0].planar_length_in, 365)
        self.save('segment-annotations', {'usable': False}, item['uid'])
        self.assertFalse(next(e for e in derive_graph(self.data_now()).edges if e.cable_classes).usable)
        config.delete_resource(self.session, self.uid, 'segment-annotations', item['uid'])
        self.assertFalse(any(e.cable_classes or not e.usable for e in derive_graph(self.data_now()).edges))

    def test_obstruction_stays_on_its_physical_row_field(self):
        self.configure_tiers(tiers=(1,), cross_tiers=(1,))
        routes = self.data['geometry']['cross_routes']
        row = next(r for r in self.data['geometry']['cabinet_rows'] if r['cabinet_number_start'] == 1)
        route = next(r for r in routes if r['cabinet_row_uid'] == row['uid'])
        central = next(b['uid'] for b in self.data['bands'] if b['code'] == 'CENTRAL')
        south = next(b['uid'] for b in self.data['bands'] if b['code'] == 'SOUTH')
        request = {'cross_route_uid': route['uid'], 'from_passage_band_uid': central, 'to_passage_band_uid': south, 'usable': False}
        self.save('segment-annotations', request)
        data = self.data_now()
        graph = derive_graph(data)
        blocked = [e for e in graph.edges if not e.usable]
        self.assertEqual(len(blocked), 1)
        self.assertEqual({e.planar_length_in for e in blocked}, {389})
        alias = next(r for r in routes if r['uid'] != route['uid'] and r['station_in'] == route['station_in'])
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('segment-annotations', {**request, 'cross_route_uid': alias['uid']})

    def test_segment_annotation_api_validates_scope_spans_and_permissions(self):
        self.session.commit()
        with patch('backend.api.routing.session_factory', return_value=self.factory):
            client = TestClient(app)
            base = f'/routing/layouts/{self.uid}/segment-annotations'
            request = {'passage_band_uid': self.north(), 'start_station_in': 50, 'end_station_in': 150}
            for invalid in ({'end_station_in': 50}, {'end_station_in': 150.5}, {'tier': 4}, {'cable_classes': ['UNKNOWN']},
                            {'passage_band_uid': 'foreign-layout'}, {'passage_band_uid': next(b['uid'] for b in self.data['bands'] if b['kind'] == 'ROW_FIELD')},
                            {'end_station_in': 999999}):
                self.assertEqual(client.post(base, json={**request, **invalid}).status_code, 422)
            self.assertEqual(client.post(base, json=request, headers={'x-user-role': 'viewer'}).status_code, 403)
            saved = client.post(base, json=request)
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(client.post(base, json={**request, 'start_station_in': 100}).status_code, 422)
            uid = saved.json()['uid']
            self.assertEqual(client.patch(base + '/' + uid, json={'usable': False}).status_code, 200)
            self.assertEqual(client.get(base + '/' + uid).json()['usable'], False)
            self.assertEqual(client.delete(base + '/' + uid).status_code, 204)
            self.assertEqual(client.get(base).json(), [])

    def test_cross_annotations_reject_nonadjacent_passages(self):
        passages = sorted((b for b in self.data['bands'] if b['kind'] == 'PASSAGE'), key=lambda b: b['ordinal'])
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('segment-annotations', {'cross_route_uid': self.data['cross_routes'][0]['uid'],
                'from_passage_band_uid': passages[0]['uid'], 'to_passage_band_uid': passages[2]['uid']})

    def test_api_crud_errors_permissions_and_preview(self):
        self.session.commit()
        with patch('backend.api.routing.session_factory', return_value=self.factory):
            client = TestClient(app)
            base = f'/routing/layouts/{self.uid}'
            self.assertEqual(client.get(base).status_code, 200)
            self.assertEqual(client.get('/routing/layouts', params={'project_uid': 'OTHER'}).json(), [])
            self.assertEqual(client.post('/routing/initialize-lbb01', json={}).json()['layout']['uid'], self.uid)
            request = {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'}
            response = client.post(base + '/passage-tiers', json=request)
            self.assertEqual(response.status_code, 200, response.text)
            uid = response.json()['uid']
            self.assertEqual(client.post(base + '/passage-tiers', json=request).status_code, 409)
            self.assertEqual(client.patch(base + '/passage-tiers/' + uid, json={'enabled': False}).status_code, 200)
            self.assertEqual(client.delete(base + '/passage-tiers/' + uid).status_code, 204)
            self.assertEqual(client.get(base + '/passage-tiers/' + uid).status_code, 404)
            self.assertEqual(client.post(base + '/passage-tiers', json=request, headers={'x-user-role': 'viewer'}).status_code, 403)
            self.assertEqual(client.post(base + '/passage-tiers', json={**request, 'tier': 4}).status_code, 422)
            field = next(b for b in self.data['bands'] if b['kind'] == 'ROW_FIELD')
            self.assertEqual(client.post(base + '/passage-tiers', json={**request, 'passage_band_uid': field['uid']}).status_code, 422)
            self.assertEqual(client.post(base + '/route-preview', json={'start_node_id': 'missing', 'end_node_id': 'missing'}).status_code, 422)
            self.assertEqual(client.patch(base + '/cabinet-rows/' + self.data['cabinet_rows'][0]['uid'], json={'row_pair_uid': 'another-layout'}).status_code, 422)
            self.assertEqual(client.delete(base + '/sections/' + self.data['sections'][0]['uid']).status_code, 422)
            # A failed request rolls back fully; the scaffold remains usable.
            self.assertEqual(len(client.get(base).json()['sections']), 5)
            self.assertEqual(client.get('/health').json(), {'status': 'ok'})

    def test_api_successful_preview_and_opening_crud(self):
        self.session.commit()
        with patch('backend.api.routing.session_factory', return_value=self.factory):
            client = TestClient(app)
            base = f'/routing/layouts/{self.uid}'
            for tier in (1, 2):
                response = client.post(base + '/passage-tiers', json={'passage_band_uid': self.north(), 'tier': tier, 'pathway_type': 'LADDER_RACK'})
                self.assertEqual(response.status_code, 200)
            response = client.post(base + '/vertical-transitions', json={'passage_band_uid': self.north(), 'station_in': 100, 'lower_tier': 1, 'upper_tier': 2, 'label': 'API-VT'})
            self.assertEqual(response.status_code, 200, response.text)
            opening = response.json()['uid']
            request = {'start_node_id': self.passage_id(1), 'end_node_id': self.passage_id(2)}
            preview = client.post(base + '/route-preview', json=request)
            self.assertEqual(preview.status_code, 200, preview.text)
            self.assertEqual(preview.json()['planar_length_in'], 200)
            self.assertEqual(preview.json()['vertical_transition_count'], 1)
            self.assertEqual({e['width_in'] for e in preview.json()['edges'] if e['edge_type'] == 'PASSAGE'}, {34})
            self.assertTrue(all(e['width_in'] is None for e in preview.json()['edges'] if e['edge_type'] == 'VERTICAL'))
            self.assertEqual(client.patch(base + '/vertical-transitions/' + opening, json={'enabled': False}).status_code, 200)
            self.assertEqual(client.post(base + '/route-preview', json=request).status_code, 422)
            self.assertEqual(client.patch(base + '/vertical-transitions/' + opening, json={'enabled': True, 'label': 'Edited opening'}).status_code, 200)
            self.assertEqual(client.post(base + '/route-preview', json=request).json()['vertical_opening_labels'], ['Edited opening'])
            self.assertEqual(client.delete(base + '/vertical-transitions/' + opening).status_code, 204)
            self.assertEqual(client.post(base + '/route-preview', json=request).status_code, 422)


    def test_measured_elevation_references_are_scoped_without_guessing_top_tier(self):
        self.assertEqual((self.data['layout']['bottom_basket_elevation_in'], self.data['layout']['north_south_top_elevation_in']), (98, 116))
        self.assertEqual(self.data['passage_tiers'], [])
        bottom = self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'BASKET_TRAY'})
        self.assertEqual(bottom['elevation_reference'], 'BOTTOM_BASKET')
        upper = self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 2, 'pathway_type': 'LADDER_RACK'})
        self.assertIsNone(upper['elevation_reference'])
        self.assertIsNone(upper['elevation_in'])
        self.save('passage-tiers', {'elevation_reference': 'NORTH_SOUTH_TOP'}, upper['uid'])
        resolved = self.data_now()
        self.assertEqual({p['effective_elevation_in'] for p in resolved['passage_tiers']}, {98, 116})
        graph = derive_graph(resolved)
        self.assertEqual({e.elevation_in for e in graph.edges}, {98, 116})
        self.assertFalse(any(e.edge_type == 'VERTICAL' for e in graph.edges))
        self.save('segment-annotations', {'passage_band_uid': self.north(), 'start_station_in': 0, 'end_station_in': 108})
        self.assertEqual(derive_graph(self.data_now()).nodes[0].id, graph.nodes[0].id)
        central = next(b['uid'] for b in self.data['bands'] if b['code'] == 'CENTRAL')
        for invalid in ({'passage_band_uid': central, 'tier': 2, 'pathway_type': 'LADDER_RACK', 'elevation_reference': 'NORTH_SOUTH_TOP'},
                        {'passage_band_uid': self.north(), 'tier': 3, 'pathway_type': 'LADDER_RACK'},
                        {'passage_band_uid': central, 'tier': 1, 'pathway_type': 'LADDER_RACK', 'elevation_reference': 'BOTTOM_BASKET'}):
            with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
                self.save('passage-tiers', invalid)
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('passage-tiers', {'elevation_in': 120}, upper['uid'])
        self.save('passage-tiers', {'elevation_reference': None}, upper['uid'])
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 3, 'pathway_type': 'LADDER_RACK', 'elevation_reference': 'NORTH_SOUTH_TOP'})
        self.assertIsNone(next(p for p in self.data_now()['passage_tiers'] if p['uid'] == upper['uid'])['effective_elevation_in'])

    def test_measured_elevations_are_not_copied_to_other_buildings(self):
        self.session.add(db.Building(uid='LBB01:B', project_uid='LBB01', building_id='B'))
        self.session.flush()
        self.session.add(db.Room(uid='LBB01:B:DH1-1', project_uid='LBB01', building_uid='LBB01:B', room_id='DH1-1'))
        self.session.flush()
        other = config.initialize_lbb01(self.session, 'B')
        self.assertIsNone(other['layout']['bottom_basket_elevation_in'])
        self.assertIsNone(other['layout']['north_south_top_elevation_in'])
        self.assertEqual(other['passage_tiers'], [])

    def section_span(self, start=0, end=108, tier=None, **extra):
        return self.save('segment-annotations', {'passage_band_uid': self.north(), 'start_station_in': start, 'end_station_in': end, 'tier': tier, **extra})

    def placement(self, parent, **extra):
        return self.save('bundle-placements', {'segment_annotation_uid': parent['uid'], 'tier': 1, 'label': 'G1', **extra})

    def test_default_integer_grid_multi_cell_occupation_bounds_and_overlap(self):
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        parent = self.section_span()
        self.assertEqual((parent['grid_columns'], parent['grid_rows']), (12, 8))
        first = self.placement(parent, position=2, layer=1, slot_width=3, slot_height=2)
        section = self.data_now()['section_occupations'][0]
        self.assertEqual((len(section['cells']), len(section['cells'][0])), (8, 12))
        self.assertEqual(sum(value > 0 for row in section['cells'] for value in row), 6)
        self.assertEqual(section['cells'][0][1:4], [1, 1, 1])
        self.assertEqual(section['occupants'], [{'value': 1, 'placement_uid': first['uid']}])
        for invalid in ({'position': 12, 'slot_width': 2}, {'layer': 8, 'slot_height': 2}, {'position': 4, 'layer': 2}):
            with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
                self.placement(parent, **invalid)
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('segment-annotations', {'grid_columns': 3}, parent['uid'])
        self.save('bundle-placements', {'enabled': False}, first['uid'])
        self.placement(parent, position=3, layer=2)

    def test_physical_rectangle_and_grid_are_independent_and_integer_inches(self):
        from backend.schemas.routing import BundlePlacementInput
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        parent = self.section_span(section_height_in=8)
        values = dict(layer=None, position=None, slot_width=None, slot_height=None, offset_across_in=0, offset_up_in=0, occupied_width_in=4, occupied_height_in=2)
        first = self.placement(parent, **values)
        self.assertIsNone(first['slot_width'])
        self.placement(parent, **{**values, 'offset_across_in': 4})  # Touching edges are valid.
        for invalid in ({'offset_across_in': 3}, {'occupied_width_in': 35}, {'offset_up_in': 7}):
            with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
                self.placement(parent, **{**values, **invalid})
        for invalid in ({'occupied_width_in': 1.5}, {'occupied_height_in': 0}, {'offset_up_in': None}):
            with self.assertRaises(ValidationError):
                BundlePlacementInput.model_validate({'segment_annotation_uid': parent['uid'], 'tier': 1, 'label': 'G1', **values, **invalid})
        self.save('bundle-placements', {'layer': 3, 'position': 3, 'slot_width': 2, 'slot_height': 2}, first['uid'])
        section = self.data_now()['section_occupations'][0]
        self.assertEqual(len(section['rectangles']), 2)
        self.assertEqual(sum(v > 0 for row in section['cells'] for v in row), 4)
        self.save('segment-annotations', {'grid_columns': 20}, parent['uid'])
        self.assertEqual(next(p for p in self.data_now()['bundle_placements'] if p['uid'] == first['uid'])['occupied_width_in'], 4)

    def test_all_passage_junctions_share_one_node_per_tier_with_opening_roles(self):
        self.configure_tiers(tiers=(1, 2), cross_tiers=(1, 2))
        self.save('vertical-transitions', {'passage_band_uid': self.north(), 'station_in': 108, 'lower_tier': 1, 'upper_tier': 2})
        graph = derive_graph(self.data_now())
        for code in ('NORTH', 'CENTRAL', 'SOUTH'):
            for tier in (1, 2):
                matches = [n for n in graph.nodes if n.station_in == 108 and n.passage_code == code and n.tier == tier]
                self.assertEqual(len(matches), 1)
                node = matches[0]
                self.assertEqual(node.node_type, 'JUNCTION')
                self.assertIn('JUNCTION', node.roles)
                self.assertTrue(any(e.edge_type == 'CROSS_ROUTE' and node.id in (e.source_node_id, e.target_node_id) for e in graph.edges))
                if code == 'NORTH':
                    self.assertIn('TIER_OPENING', node.roles)

    def test_bundle_junction_connections_reference_span_ends_and_cascade(self):
        self.configure_tiers(tiers=(1,), cross_tiers=(1,))
        a = self.placement(self.section_span())
        central = next(b['uid'] for b in self.data['bands'] if b['code'] == 'CENTRAL')
        route = next(r for r in self.data['geometry']['cross_routes'] if r['station_in'] == 108 and self.north() in r['passage_band_uids'])
        parent = self.save('segment-annotations', {'cross_route_uid': route['uid'], 'from_passage_band_uid': self.north(), 'to_passage_band_uid': central})
        b = self.placement(parent)
        values = {'from_placement_uid': a['uid'], 'from_end': 'END', 'to_placement_uid': b['uid'], 'to_end': 'START'}
        connection = self.save('bundle-connections', values)
        resolved = self.data_now()
        item = resolved['bundle_connections'][0]
        self.assertEqual(item['from_node_id'], item['to_node_id'])
        node = next(n for n in derive_graph(resolved).nodes if n.id == item['from_node_id'])
        self.assertIn(connection['uid'], node.bundle_connection_uids)
        for invalid in ({'from_end': 'START'}, {'from_placement_uid': 'foreign'}, {'vertical_transition_uid': 'missing'}):
            with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
                self.save('bundle-connections', {**values, **invalid})
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('bundle-connections', {'from_placement_uid': b['uid'], 'from_end': 'START', 'to_placement_uid': a['uid'], 'to_end': 'END'})
        config.delete_resource(self.session, self.uid, 'bundle-placements', a['uid'])
        self.assertEqual(self.data_now()['bundle_connections'], [])

    def test_bundle_tier_connection_requires_matching_explicit_opening(self):
        self.configure_tiers(tiers=(1, 2, 3), cross_tiers=())
        a = self.placement(self.section_span(tier=1))
        b = self.placement(self.section_span(108, 276, tier=2), tier=2)
        values = {'from_placement_uid': a['uid'], 'from_end': 'END', 'to_placement_uid': b['uid'], 'to_end': 'START'}
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('bundle-connections', values)
        opening = self.save('vertical-transitions', {'passage_band_uid': self.north(), 'station_in': 108, 'lower_tier': 1, 'upper_tier': 2})
        self.save('bundle-connections', {**values, 'vertical_transition_uid': opening['uid']})
        with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
            self.save('vertical-transitions', {'enabled': False}, opening['uid'])
        self.assertEqual(len(self.data_now()['bundle_connections']), 1)

    def test_cabinet_attachments_do_not_insert_graph_nodes_and_validate_offsets(self):
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        parent = self.section_span()
        self.session.add(db.Cabinet(uid='cab21', project_uid='LBB01', building_uid='LBB01:A', room_uid='LBB01:A:DH1-1', cabinet_id='021'))
        self.session.flush()
        before = derive_graph(self.data_now())
        values = {'segment_annotation_uid': parent['uid'], 'cabinet_uid': 'cab21', 'offset_in': 17}
        saved = self.save('cabinet-attachments', values)
        after = self.data_now()
        self.assertEqual(before.nodes, derive_graph(after).nodes)
        self.assertEqual((after['cabinet_attachments'][0]['x_in'], after['cabinet_attachments'][0]['y_in']), (17, 17))
        self.assertTrue(any(saved['uid'] in e.cabinet_attachment_uids for e in derive_graph(after).edges))
        for invalid in ({'offset_in': 109}, {'cabinet_uid': 'other-hall'}, {'segment_annotation_uid': 'foreign'}):
            with self.assertRaises(config.RoutingConfigurationError), self.session.begin_nested():
                self.save('cabinet-attachments', {**values, **invalid})
        config.delete_resource(self.session, self.uid, 'segment-annotations', parent['uid'])
        self.assertEqual(self.data_now()['cabinet_attachments'], [])

    def test_occupation_api_roundtrip_and_new_resource_permissions(self):
        self.save('passage-tiers', {'passage_band_uid': self.north(), 'tier': 1, 'pathway_type': 'LADDER_RACK'})
        parent = self.section_span()
        self.session.commit()
        with patch('backend.api.routing.session_factory', return_value=self.factory):
            client = TestClient(app)
            base = f'/routing/layouts/{self.uid}'
            values = {'segment_annotation_uid': parent['uid'], 'tier': 1, 'label': 'API rectangular bundle', 'layer': None, 'position': None, 'slot_width': None, 'slot_height': None, 'offset_across_in': 1, 'offset_up_in': 2, 'occupied_width_in': 6, 'occupied_height_in': 3}
            response = client.post(base + '/bundle-placements', json=values)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(client.get(base).json()['section_occupations'][0]['rectangles'][0]['occupied_width_in'], 6)
            for resource in ('bundle-connections', 'cabinet-attachments'):
                self.assertEqual(client.get(base + '/' + resource).json(), [])
                self.assertEqual(client.post(base + '/' + resource, json={}, headers={'x-user-role': 'viewer'}).status_code, 403)
            self.assertEqual(client.patch(base + '/segment-annotations/' + parent['uid'], json={'grid_columns': 0}).status_code, 422)


class PathfindingPriorityTests(unittest.TestCase):
    def graph(self, specifications):
        ids = sorted({n for spec in specifications for n in spec[1:3]})
        nodes = [GraphNode(id=n, node_type='PASSAGE_STATION', x_in=0, y_in=17, station_in=0, tier=1,
                           passage_code='NORTH', passage_band_uid='north') for n in ids]
        edges = [GraphEdge(id=uid, source_node_id=a, target_node_id=b, planar_length_in=length,
                           edge_type=kind, tier=1, passage_code='NORTH', vertical_transition_uid='vt' if kind == 'VERTICAL' else None)
                 for uid, a, b, length, kind in specifications]
        return RoutingGraph(nodes=nodes, edges=edges)

    def run_route(self, specifications):
        data = {'cross_routes': [], 'cabinet_rows': [], 'sections': [], 'vertical_transitions': [{'uid': 'vt', 'label': 'VT'}]}
        return preview_route(self.graph(specifications), data, 'a', 'z')

    def test_fewer_vertical_before_shorter_planar(self):
        result = self.run_route([('long', 'a', 'z', 1000, 'PASSAGE'), ('v1', 'a', 'b', 0, 'VERTICAL'), ('short', 'b', 'c', 1, 'PASSAGE'), ('v2', 'c', 'z', 0, 'VERTICAL')])
        self.assertEqual([e.id for e in result.edges], ['long'])

    def test_planar_before_edge_count(self):
        result = self.run_route([('long', 'a', 'z', 100, 'PASSAGE'), ('short1', 'a', 'b', 1, 'PASSAGE'), ('short2', 'b', 'z', 1, 'PASSAGE')])
        self.assertEqual(result.planar_length_in, 2)

    def test_edge_count_before_stable_id(self):
        result = self.run_route([('z-direct', 'a', 'z', 2, 'PASSAGE'), ('a-short1', 'a', 'b', 1, 'PASSAGE'), ('a-short2', 'b', 'z', 1, 'PASSAGE')])
        self.assertEqual([e.id for e in result.edges], ['z-direct'])

    def test_stable_id_tie_break(self):
        specifications = [('b1', 'a', 'b', 1, 'PASSAGE'), ('b2', 'b', 'z', 1, 'PASSAGE'), ('a1', 'a', 'c', 1, 'PASSAGE'), ('a2', 'c', 'z', 1, 'PASSAGE')]
        self.assertEqual([e.id for e in self.run_route(specifications).edges], ['a1', 'a2'])
        self.assertEqual(self.run_route(specifications), self.run_route(list(reversed(specifications))))


if __name__ == '__main__':
    unittest.main()
