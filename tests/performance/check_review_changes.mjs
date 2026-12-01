/** Run the real TypeScript merger on a rolled-back, full-inventory API fixture. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {applyReviewChanges} from '../../frontend/web/src/routing/reviewChanges.ts';
import {decodeCableReview,encodeReviewSummary} from '../../frontend/web/src/routing/reviewEncoding.ts';

const fixture=JSON.parse(readFileSync(new URL('../../tmp/review-changes-fixture.json',import.meta.url),'utf8'));
const before=decodeCableReview(fixture.before),expected=decodeCableReview(fixture.after);
const started=performance.now(),merged=applyReviewChanges(before,fixture.patch),elapsed=performance.now()-started;
assert.deepEqual({...merged,build_ms:0},{...expected,build_ms:0});
assert.equal(merged.planning_segments,before.planning_segments);
const changed=new Set(fixture.patch.group_updates.map(g=>g.index));
before.groups.forEach((group,index)=>{if(!changed.has(index))assert.equal(merged.groups[index],group);});
const cached=decodeCableReview(encodeReviewSummary(merged));
assert.equal(cached.review_revision,merged.review_revision);
assert.deepEqual(cached.groups,merged.groups);
const result={groups:merged.groups.length,changed_groups:changed.size,changed_loads:fixture.patch.load_updates.length,merge_ms:Math.round(elapsed*100)/100,
  matches_full_reload:true,unchanged_objects_preserved:true,summary_cache_round_trip:true};
writeFileSync(new URL('../../tmp/review-changes-client-audit.json',import.meta.url),JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
