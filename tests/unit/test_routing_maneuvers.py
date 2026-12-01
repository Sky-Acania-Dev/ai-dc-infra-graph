"""Actual group chains may reverse only at explicit, versioned U-turn occurrences."""
import copy
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.main import app
from backend.services.routing_configuration import RoutingConfigurationError
from backend.services.routing_manual_paths import validate_chain, chain_legs, resolve_legs
from tests.unit import test_routing_manual as manual_support


class RouteManeuverTests(unittest.TestCase):
    def setUp(self):
        self.fixture=manual_support.ManualRouteTests(); self.fixture.setUp(); self.addCleanup(self.fixture.doCleanups)
        self.group,self.planner=self.fixture.group,self.fixture.planner
        self.source,self.destination=self.group['source_cabinet_uid'],self.group['destination_cabinet_uid']
        self.base=self.group['route']['load_ids']
        start=self.planner.endpoint(self.source,1)
        self.spur=next(eid for _,eid in self.planner.adjacency[start] if eid != self.base[0])
        self.ids=[self.spur,self.spur]+self.base
        self.stops=[dict(uid='turn-1',kind='U_TURN',after_edge_index=0,position_in=1,extra_length_in=96,notes='Return from off-route segment')]

    def test_explicit_turn_returns_opposite_flow_then_reuses_original_route(self):
        points,complete=validate_chain(self.planner,self.source,self.destination,self.ids,True,maneuvers=self.stops)
        self.assertTrue(complete); self.assertEqual(points[0],points[2]);self.assertNotEqual(points[0],points[1])
        legs=chain_legs(self.planner,points,self.ids,self.stops)
        self.assertTrue(any('maneuver' in leg for leg in legs))
        self.assertFalse(any('guide:' in str(leg) for leg in legs))
        loaded=resolve_legs(self.planner,self.source,self.destination,legs)
        self.assertEqual(loaded['load_ids'],self.ids)
        self.assertEqual(loaded['planar_length_in'],self.group['route']['planar_length_in']+2*self.planner.edges[self.spur]['planar_length_in'])
        self.assertEqual(loaded['extra_stored_length_in'],96)
        self.assertEqual(loaded['maneuvers'][0]['kind'],'U_TURN')
        self.assertEqual(loaded['maneuvers'][0]['position_in'],1)

    def test_multiple_turns_and_slack_stop_remain_distinct_and_preserve_direction(self):
        ids=[self.spur,self.spur,self.spur,self.spur]+self.base
        stops=self.stops+[dict(uid='turn-2',kind='U_TURN',after_edge_index=2),dict(uid='slack-3',kind='SLACK_STORAGE',after_edge_index=len(ids)-1,extra_length_in=48)]
        points,_=validate_chain(self.planner,self.source,self.destination,ids,True,maneuvers=stops)
        loaded=resolve_legs(self.planner,self.source,self.destination,chain_legs(self.planner,points,ids,stops))
        self.assertEqual(loaded['load_ids'],ids)
        self.assertEqual([m['kind'] for m in loaded['maneuvers']],['U_TURN','U_TURN','SLACK_STORAGE'])
        self.assertEqual(loaded['extra_stored_length_in'],144)
        self.assertEqual(loaded['unspecified_storage_length_count'],1)

    def test_unmarked_backtracking_fake_slack_and_invalid_maneuvers_rejected(self):
        invalid=[[],[{**self.stops[0],'kind':'SLACK_STORAGE'}],[{**self.stops[0],'after_edge_index':99}],
                 [self.stops[0],self.stops[0]],[{**self.stops[0],'position_in':999999}]]
        for stops in invalid:
            with self.subTest(stops=stops),self.assertRaises(RoutingConfigurationError):
                validate_chain(self.planner,self.source,self.destination,self.ids,True,maneuvers=stops)
        with self.assertRaises(RoutingConfigurationError):
            validate_chain(self.planner,self.source,self.destination,self.base,True,maneuvers=self.stops)

    def test_api_save_reload_unique_memberships_and_atomic_rejection(self):
        case=self.fixture.case;case.session.commit()
        with patch('backend.api.routing.session_factory',return_value=case.factory), \
             patch('backend.services.routing_cable_review.resolved_layout',return_value=self.fixture.data), \
             patch('backend.services.routing_cable_review.inventory_cables',return_value=self.fixture.cables):
            client=TestClient(app);url=f'/routing/layouts/{case.uid}'
            payload=dict(topology_revision=self.fixture.review['topology_revision'],groups=[dict(group_uid=self.group['uid'],expected_version=None,
                segment_ids=self.ids,start_tier=1,end_tier=1,maneuvers=self.stops)])
            saved=client.post(url+'/manual-routes/batch',json=payload)
            self.assertEqual(saved.status_code,200,saved.text)
            review=client.get(url+'/cable-review').json()
            group=next(g for g in review['groups'] if g['uid']==self.group['uid'])
            self.assertEqual(group['route']['load_ids'],self.ids)
            self.assertEqual(group['route']['maneuvers'][0]['uid'],'turn-1')
            for load in review['loads']:
                self.assertEqual(len(load['group_uids']),len(set(load['group_uids'])))
                self.assertEqual(load['cable_count'],sum(g['count'] for g in review['groups'] if g['uid'] in load['group_uids']))
            self.assertEqual(client.post(url+'/manual-routes/batch',json=payload).status_code,409)
            corrupt=copy.deepcopy(payload);corrupt['groups'][0]['expected_version']=group['manual_version'];corrupt['groups'][0]['maneuvers']=[]
            self.assertEqual(client.post(url+'/manual-routes/batch',json=corrupt).status_code,422)
            self.assertEqual(next(g for g in client.get(url+'/cable-review').json()['groups'] if g['uid']==group['uid'])['manual_version'],group['manual_version'])
