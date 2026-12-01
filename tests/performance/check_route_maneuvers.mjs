import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {applyReviewChanges} from '../../frontend/web/src/routing/reviewChanges.ts';
import {decodeCableReview,encodeReviewSummary} from '../../frontend/web/src/routing/reviewEncoding.ts';
import {ManualRouteEngine} from '../../frontend/web/src/routing/manualRouteEngine.ts';
const fixture=JSON.parse(readFileSync(new URL('../../tmp/route-maneuvers-fixture.json',import.meta.url),'utf8'));
const before=decodeCableReview(fixture.before),review=applyReviewChanges(before,fixture.patch),expected=decodeCableReview(fixture.after);
assert.deepEqual({...review,build_ms:0},{...expected,build_ms:0});
const engine=new ManualRouteEngine(review.planning_segments);
for(const {value} of fixture.patch.group_updates){
  const group=review.groups.find(g=>g.uid===value.uid),path=group.route;
  assert.equal(engine.isComplete(group,{ids:path.load_ids,checkpoints:[],startTier:group.start_tier,endTier:group.end_tier,maneuvers:path.maneuvers}),true);
  assert.equal(path.load_ids[0],path.load_ids[1]);assert.equal(path.maneuvers.length,2);assert.equal(path.extra_stored_length_in,144);
}
const restored=decodeCableReview(encodeReviewSummary(review));
assert.deepEqual(restored.groups,review.groups);
const result={groups:review.groups.length,actual_maneuver_groups:fixture.patch.group_updates.length,valid_complete_chains:true,compact_merge_matches_reload:true,cache_preserves_repeated_visits:true};
writeFileSync(new URL('../../tmp/route-maneuvers-client-audit.json',import.meta.url),JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
