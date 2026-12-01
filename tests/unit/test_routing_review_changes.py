"""Compact responses retain memberships, counts, ordering and concurrent edits."""
import copy
import unittest
from types import SimpleNamespace

from backend.services.routing_review_changes import mutation_result, stamp_review


def apply_changes(before, patch):
    """Test-side indexed merge, also checked by the production TypeScript merger."""
    result = {**copy.deepcopy(before), **patch['summary']}
    for item in patch['group_updates']:
        result['groups'][item['index']] = item['value']
    loads = {load['edge_index']: load for load in result['loads']}
    for item in patch['load_updates']:
        if item['value'] is None:
            loads.pop(item['edge_index'], None)
        else:
            loads[item['edge_index']] = item['value']
    result['loads'] = [loads[i] for i in sorted(loads)]
    return result


class ReviewChangesTests(unittest.TestCase):
    def setUp(self):
        self.before = stamp_review(dict(encoding='indexed-v1', scope='hall', topology_revision='graph', build_ms=10,
            groups=[dict(uid='a', count=2, route=dict(edge_indices=[0]), manual_version=None),
                    dict(uid='b', count=4, route=dict(edge_indices=[0]), manual_version=None),
                    dict(uid='c', count=8, route=dict(edge_indices=[4]), manual_version=None)],
            planning_segments=[dict(id=str(i)) for i in range(5)],
            loads=[dict(edge_index=0, group_indices=[0, 1], cable_count=6, cable_classes=['LC']),
                   dict(edge_index=4, group_indices=[2], cable_count=8, cable_classes=['MPO'])],
            cables=[], cabinet_uids=['source', 'destination'], routed_cable_count=14, manual_group_count=0))
        self.after = copy.deepcopy(self.before)
        self.after['groups'][0].update(route=dict(edge_indices=[1, 2, 3]), manual_version='v1')
        self.after['manual_group_count'] = 1
        self.after['loads'] = [dict(edge_index=0, group_indices=[1], cable_count=4, cable_classes=['LC'])] + [
            dict(edge_index=i, group_indices=[0], cable_count=2, cable_classes=['LC']) for i in (1, 2, 3)] + [self.after['loads'][1]]
        stamp_review(self.after)

    def request(self, **overrides):
        return SimpleNamespace(**dict(dict(response_mode='changes', expected_review_revision=self.before['review_revision'],
            groups=[SimpleNamespace(group_uid='a')]), **overrides))

    def test_patch_contains_only_changed_group_and_affected_memberships(self):
        original = copy.deepcopy(self.before)
        result = mutation_result(self.before, self.after, self.request())
        self.assertNotIn('review', result)
        patch = result['review_patch']
        self.assertEqual([g['value']['uid'] for g in patch['group_updates']], ['a'])
        self.assertEqual([load['edge_index'] for load in patch['load_updates']], [0, 1, 2, 3])
        self.assertNotIn('planning_segments', patch)
        self.assertNotIn('cabinet_uids', patch['summary'])
        self.assertEqual(apply_changes(self.before, patch), self.after)
        self.assertEqual(self.before, original)

    def test_empty_load_is_removed_and_summaries_update(self):
        after = copy.deepcopy(self.before)
        after['groups'][2].update(route=None, manual_version='reset')
        after['loads'].pop()
        after['routed_cable_count'] = 6
        stamp_review(after)
        result = mutation_result(self.before, after, self.request(groups=[SimpleNamespace(group_uid='c')]))
        patch = result['review_patch']
        self.assertEqual(patch['load_updates'], [dict(edge_index=4, value=None)])
        self.assertEqual(apply_changes(self.before, patch), after)

    def test_stale_or_unversioned_clients_receive_authoritative_full_review(self):
        for revision in (None, 'stale'):
            response = mutation_result(self.before, self.after, self.request(expected_review_revision=revision))
            self.assertEqual(response['review'], self.after)
            self.assertNotIn('review_patch', response)
        self.assertIn('review', mutation_result(self.before, self.after, self.request(response_mode='full')))

    def test_revision_tracks_unselected_metadata_storage_and_topology_but_not_timing(self):
        changed = copy.deepcopy(self.before); changed['build_ms'] = 999
        self.assertEqual(stamp_review(changed)['review_revision'], self.before['review_revision'])
        for edit in ('manual', 'storage', 'graph'):
            changed = copy.deepcopy(self.before)
            if edit == 'manual': changed['groups'][1]['manual_version'] = 'another-technician'
            elif edit == 'storage': changed['groups'][1]['storage_assignment'] = dict(version='storage-v1')
            else: changed['planning_segments'][0]['width_in'] = 34
            self.assertNotEqual(stamp_review(changed)['review_revision'], self.before['review_revision'])

    def test_new_group_or_graph_table_order_cannot_be_patched(self):
        changed = copy.deepcopy(self.after); changed['groups'].reverse()
        self.assertIn('review', mutation_result(self.before, stamp_review(changed), self.request()))
        changed = copy.deepcopy(self.after); changed['planning_segments'].reverse()
        self.assertIn('review', mutation_result(self.before, stamp_review(changed), self.request()))
