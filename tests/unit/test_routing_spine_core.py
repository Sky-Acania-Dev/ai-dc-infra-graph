import unittest

from backend.services.routing_lbb01_spine_core import drawn_route, plan_drawn_route, section_profile
from backend.services.routing_section_order import spine_core_units


LAYOUT = {'room_uid': 'LBB01:A:DH1', 'physical_hall_code': 'DH1'}


class SpineCoreTests(unittest.TestCase):
    def test_drawn_cohorts_and_independent_tray_labels(self):
        def design(core, spine, layout=LAYOUT, phase='RoCE'):
            return drawn_route(layout, dict(cabinet_id=str(core), category='T1-RO-v1a'),
                               dict(cabinet_id=str(spine), category='T2-RO-v1b'), 'MPO12-SMF', {phase})

        south = design(62, 389)
        self.assertEqual((south.family, south.passage, south.passage_tier, south.spine_tiers), ('A', 'SOUTH', 2, (3,)))
        north = design(82, 1192)
        self.assertEqual((north.family, north.passage, north.passage_tier, north.spine_tiers), ('C', 'NORTH', 1, (1, 2)))
        self.assertEqual(north.core_tier, 3)
        upper = design(1042, 1182)
        self.assertEqual((upper.core_tier, upper.passage_tier, upper.spine_tiers), (3, 2, (3,)))
        self.assertIsNone(design(712, 402).passage_tier)
        self.assertEqual(design(732, 1202).metadata()['zone'], 'INNER')
        self.assertIsNone(design(1342, 382))
        self.assertIsNone(design(61, 382))
        self.assertIsNone(design(62, 389, phase='Management & Ethernet'))
        self.assertIsNone(design(62, 389, layout={**LAYOUT, 'room_uid': 'MSK01:A:DH1'}))

    def test_profile_only_covers_drawn_spans_and_uses_actual_counts(self):
        rows = [{'uid': 'c', 'cabinet_number_start': 61}, {'uid': 's', 'cabinet_number_start': 381}]
        routes = [{'cabinet_row_uid': 'c', 'station_in': 100}, {'cabinet_row_uid': 's', 'station_in': 300}]
        data = dict(layout=LAYOUT, bands=[dict(uid='south', code='SOUTH')], geometry=dict(cabinet_rows=rows, cross_routes=routes))
        span = dict(passage_band_uid='south', tier=2, start_station_in=110, end_station_in=210)
        groups = [dict(spine_core_design={'family': 'A'}, route={'method': 'SCHEMATIC'}, count=128),
                  dict(cable_class='CAT6', count=12)]
        profile = section_profile(data, span, groups)
        self.assertEqual((profile['outer_family'], profile['inner_family'], profile['routed_spine_core_count'], profile['cat6_count']), ('A', 'B', 128, 12))
        self.assertIsNone(section_profile(data, {**span, 'start_station_in': 300, 'end_station_in': 320}, groups))

    def test_row_82_crosses_on_tier_three_and_requires_the_north_bottom_opening(self):
        from backend.services.routing_lbb01_rack_trays import resolve_rack_trays
        from backend.services.routing_manual_paths import chain_legs, resolve_legs, validate_chain
        from backend.services.routing_planning import ReviewPlanner
        from backend.services.routing_test_profile import configure_hall_test
        from scripts.apply_lbb01_spine_core_routes import ensure_row_82_north_drop
        from tests.unit.test_routing import RoutingTests

        case = RoutingTests()
        case.setUp()
        self.addCleanup(case.tearDown)
        configure_hall_test(case.session, case.uid)
        data = case.data_now()
        for row in data['geometry']['cabinet_rows']:
            first, last = row['cabinet_number_start'], row['cabinet_number_end']
            if not any(first <= rack <= last for rack in (82, 882, 1180, 1181, 1200, 1201)):
                continue
            for rack in range(first, last + 1):
                uid = f'rack:{rack}'
                row['existing_cabinet_uids'].append(uid)
                data['cabinets'].append(dict(cabinet_uid=uid, cabinet_id=str(rack), data_hall_id='DH1-3',
                    source_col=rack - first if row['position_in_pair'] == 'A' else last - rack))
        data['rack_trays'] = resolve_rack_trays(data)
        planner = ReviewPlanner(data, [c['cabinet_uid'] for c in data['cabinets']])
        bands = {b['uid']: b for b in data['geometry']['bands']}
        core = dict(cabinet_id='82', category='T1-RO-v1a')
        spine = dict(cabinet_id='1182', category='T2-RO-v1b')
        design = drawn_route(data['layout'], core, spine, 'MPO12-SMF', {'RoCE'})
        route, _ = plan_drawn_route(planner, bands, 'rack:82', 'rack:1182', 82, design)
        self.assertIsNone(route)
        station = planner.endpoint('rack:82', 3)[0]
        self.assertEqual(ensure_row_82_north_drop(case.session, case.uid), 1)
        self.assertEqual(ensure_row_82_north_drop(case.session, case.uid), 0)
        data['vertical_transitions'] = case.data_now()['vertical_transitions']
        planner = ReviewPlanner(data, [c['cabinet_uid'] for c in data['cabinets']])
        for destination, end_tier in ((1182, 2), (1192, 1)):
            design = drawn_route(data['layout'], core, {**spine, 'cabinet_id': str(destination)}, 'MPO12-SMF', {'RoCE'})
            for a, b, a_rack, tiers in (('rack:82', f'rack:{destination}', 82, (3, end_tier)),
                                      (f'rack:{destination}', 'rack:82', destination, (end_tier, 3))):
                route, error = plan_drawn_route(planner, bands, a, b, a_rack, design)
                self.assertIsNone(error)
                ids = route['load_ids']
                points, _ = validate_chain(planner, a, b, ids, complete=True, start_tier=tiers[0], end_tier=tiers[1])
                restored = resolve_legs(planner, a, b, chain_legs(planner, points, ids), *tiers)
                self.assertEqual(restored['load_ids'], ids)
                edges = [planner.edges[eid] for eid in ids]
                self.assertEqual({(e['passage_code'], e['tier']) for e in edges if e['edge_type'] == 'PASSAGE'}, {('NORTH', 1)})
                source_edges = [e for e in edges if e['source'][0] == e['target'][0] == station]
                self.assertEqual({e['tier'] for e in source_edges if e['edge_type'] == 'CROSS_ROUTE'}, {3})
                self.assertEqual({(e['lower_tier'], e['upper_tier']) for e in source_edges if e['edge_type'] == 'VERTICAL'}, {(1, 2), (2, 3)})

    def test_row_1042_uses_north_top_tier_and_refreshes_only_drawing_owned_routes(self):
        from copy import deepcopy
        from dataclasses import replace
        from backend.persistence.postgresql.routing_models import RoutingManualCableRoute
        from backend.services.routing_lbb01_spine_core import SCHEMATIC_EDITOR
        from backend.services.routing_manual_paths import chain_legs, resolve_legs, validate_chain
        from backend.services.routing_planning import ReviewPlanner
        from backend.services.routing_test_profile import configure_hall_test
        from scripts.apply_lbb01_spine_core_routes import refresh_saved_route
        from tests.unit.test_routing import RoutingTests

        case = RoutingTests()
        case.setUp()
        self.addCleanup(case.tearDown)
        configure_hall_test(case.session, case.uid)
        data = case.data_now()
        for row in data['geometry']['cabinet_rows']:
            first, last = row['cabinet_number_start'], row['cabinet_number_end']
            if not any(first <= rack <= last for rack in (1042, 1182, 1192)):
                continue
            for rack in range(first, last + 1):
                uid = f'rack:{rack}'
                row['existing_cabinet_uids'].append(uid)
                data['cabinets'].append(dict(cabinet_uid=uid, cabinet_id=str(rack), data_hall_id='DH1-3',
                    source_col=rack-first if row['position_in_pair'] == 'A' else last-rack))
        planner = ReviewPlanner(data, [c['cabinet_uid'] for c in data['cabinets']])
        bands = {b['uid']: b for b in data['geometry']['bands']}
        station = planner.endpoint('rack:1042', 3)[0]
        original_openings = deepcopy(data['vertical_transitions'])
        for destination in (1182, 1192):
            core = dict(cabinet_id='1042', category='T1-RO-v1a')
            spine = dict(cabinet_id=str(destination), category='T2-RO-v1b')
            design = drawn_route(data['layout'], core, spine, 'MPO12-SMF', {'RoCE'})
            for a, b, a_rack in (('rack:1042', f'rack:{destination}', 1042),
                                  (f'rack:{destination}', 'rack:1042', destination)):
                route, error = plan_drawn_route(planner, bands, a, b, a_rack, design)
                self.assertIsNone(error)
                ids = route['load_ids']
                points, _ = validate_chain(planner, a, b, ids, complete=True, start_tier=3, end_tier=3)
                self.assertEqual(resolve_legs(planner, a, b, chain_legs(planner, points, ids), 3, 3)['load_ids'], ids)
                edges = [planner.edges[eid] for eid in ids]
                self.assertEqual({(e['passage_code'], e['tier']) for e in edges if e['edge_type'] == 'PASSAGE'}, {('NORTH', 2)})
                self.assertEqual({e['tier'] for e in edges if e['edge_type'] == 'CROSS_ROUTE'}, {3})
                self.assertEqual(route['vertical_transition_count'], 2)
                self.assertTrue(all(e['planar_length_in'] == 0 for e in edges if e['edge_type'] == 'VERTICAL'))
            a, b = 'rack:1042', f'rack:{destination}'
            old, error = plan_drawn_route(planner, bands, a, b, 1042, replace(design, core_tier=None))
            self.assertIsNone(error)
            points, _ = validate_chain(planner, a, b, old['load_ids'], complete=True, start_tier=2, end_tier=3)
            saved = RoutingManualCableRoute(uid=f'saved:{destination}', routing_layout_uid=case.uid,
                source_cabinet_uid=a, destination_cabinet_uid=b, cable_type='MPO12-SMF',
                start_tier=2, end_tier=3, legs=chain_legs(planner, points, old['load_ids']),
                revision=1, version='old-version', updated_by=SCHEMATIC_EDITOR, notes='Original drawing')
            case.session.add(saved)
            case.session.flush()
            group = dict(source_cabinet_uid=a, destination_cabinet_uid=b, source_cabinet_id='1042',
                         cable_type='MPO12-SMF', spine_core_design=design.metadata())
            self.assertEqual(refresh_saved_route(case.session, case.uid, group, planner, bands), 'updated')
            self.assertEqual((saved.start_tier, saved.end_tier, saved.revision), (3, 3, 2))
            version = saved.version
            self.assertNotEqual(version, 'old-version')
            self.assertEqual(refresh_saved_route(case.session, case.uid, group, planner, bands), 'already matches drawing')
            self.assertEqual((saved.revision, saved.version), (2, version))
            saved.updated_by = 'technician'
            with self.assertRaises(ValueError):
                refresh_saved_route(case.session, case.uid, group, planner, bands)
        self.assertEqual(data['vertical_transitions'], original_openings)
        missing = deepcopy(data)
        for opening in missing['vertical_transitions']:
            if opening['station_in'] == station:
                opening['enabled'] = False
        blocked = ReviewPlanner(missing, [c['cabinet_uid'] for c in missing['cabinets']])
        route, _ = plan_drawn_route(blocked, bands, 'rack:1042', 'rack:1192', 1042, design)
        self.assertIsNone(route)

    def test_logical_profile_orders_endpoints_and_leaves_lc_above(self):
        def unit(uid, kind, cable_class):
            return dict(unit_uid=uid, review_group_uid=uid, cable_type=kind, cable_class=cable_class)

        def pack(row):
            units = [unit('near', 'MPO', 'MPO'), unit('far', 'MPO', 'MPO'), unit('lc', 'LC', 'LC'), unit('cat', 'Cat6', 'CAT6')]
            plans = {uid: dict(spine_core_design=dict(core_row=62, spine_row=382, zone='OUTER'), route=dict(planar_length_in=length))
                     for uid, length in [('near', 60), ('far', 90)]}
            _, _, packed = spine_core_units(units, plans, row, 'NORTH')
            return {u['unit_uid']: (u['position'], u['layer']) for u in packed}

        core, spine = pack(62), pack(382)
        self.assertLess(core['far'][1], core['near'][1])
        self.assertLess(spine['far'][0], spine['near'][0])
        self.assertLess(core['cat'][1], core['far'][1])
        self.assertGreater(core['lc'][1], core['near'][1])
