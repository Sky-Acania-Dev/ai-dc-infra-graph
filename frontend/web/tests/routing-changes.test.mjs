import assert from 'node:assert/strict';
import test from 'node:test';
import {applyReviewChanges,resolveReviewMutation} from '../src/routing/reviewChanges.ts';
import {decodeCableReview,encodeReviewSummary} from '../src/routing/reviewEncoding.ts';

function fixture() {
  const p=(x,y)=>({node_id:`${x}:${y}`,x_in:x,y_in:y,tier:1,passage_band_uid:null,cabinet_uid:null});
  const edge=(id,a,b)=>({id,segment_id:`span-${id}`,source:p(...a),target:p(...b),tier:1,edge_type:'CROSS_ROUTE',planar_length_in:Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])});
  const segments=[edge('e0',[0,0],[120,0]),edge('e1',[0,0],[0,60]),edge('e2',[0,60],[120,60]),edge('e3',[120,0],[120,60]),edge('e4',[200,0],[300,0])];
  const route=(ids,start=p(0,0),length=120)=>({method:'ASTAR',start,edge_indices:ids,planar_length_in:length,vertical_transition_count:0,length_label:'Planar pathway length'});
  const group=(uid,count,cable_class,path)=>({uid,count,cable_class,cable_type:cable_class,cable_uids:[],manual_version:null,manual_revision:0,route_source:'DEFAULT',route:path});
  const before={encoding:'indexed-v1',scope:'hall',review_revision:'before',topology_revision:'topology',build_ms:5,
    inventory_cable_count:14,routed_cable_count:14,unrouted_cable_count:0,same_cabinet_count:0,manual_group_count:0,
    planning_segments:segments,cables:[],cabinet_uids:['a','b','c','d'],
    groups:[group('a',2,'LC',route([0])),group('b',4,'CAT6',route([0])),group('c',8,'MPO',route([4],p(200,0),100))],
    loads:[{edge_index:0,group_indices:[0,1],cable_classes:['LC','CAT6'],cable_count:6},{edge_index:4,group_indices:[2],cable_classes:['MPO'],cable_count:8}]};
  const after=structuredClone(before);
  after.review_revision='after';after.manual_group_count=1;
  after.groups[0]={...after.groups[0],manual_version:'v1',manual_revision:1,route_source:'MANUAL',route:{...route([1,2,3],p(0,0),240),method:'MANUAL'}};
  after.loads=[{edge_index:0,group_indices:[1],cable_classes:['CAT6'],cable_count:4},...[1,2,3].map(i=>({edge_index:i,group_indices:[0],cable_classes:['LC'],cable_count:2})),after.loads[1]];
  const {groups,loads,planning_segments,cables,cabinet_uids,...summary}=after;
  const patch={encoding:'review-changes-v1',base_review_revision:'before',review_revision:'after',topology_revision:'topology',group_count:3,segment_count:5,
    group_updates:[{index:0,value:after.groups[0]}],load_updates:after.loads.filter(l=>l.edge_index!==4).map(l=>({edge_index:l.edge_index,value:l})),summary};
  return {before,after,patch};
}

test('compact merge changes one route and its memberships while retaining all unrelated objects',()=>{
  const {before,after,patch}=fixture(),review=decodeCableReview(before),original=structuredClone(review);
  const merged=applyReviewChanges(review,patch);
  assert.deepEqual(merged,decodeCableReview(after));assert.deepEqual(review,original);
  assert.equal(merged.planning_segments,review.planning_segments);
  assert.equal(merged.cables,review.cables);assert.equal(merged.cabinet_uids,review.cabinet_uids);
  assert.equal(merged.groups[1],review.groups[1]);assert.equal(merged.groups[2],review.groups[2]);
  assert.equal(merged.loads.find(l=>l.id==='e4'),review.loads.find(l=>l.id==='e4'));
  assert.deepEqual(merged.loads.find(l=>l.id==='e0').group_uids,['b']);
  assert.deepEqual(merged.groups[0].route.points.map(p=>[p.x_in,p.y_in]),[[0,0],[0,60],[120,60],[120,0]]);
  assert.equal(merged.groups[0].route.planar_length_in,240);
});

test('compact resets remove empty segment loads and refresh summary counts',()=>{
  const {before}=fixture(),review=decodeCableReview(before),group={...before.groups[2],route:null,reason:'No enabled default route'};
  const {groups,loads,planning_segments,cables,cabinet_uids,...summary}=before;
  summary.review_revision='reset';summary.routed_cable_count=6;summary.unrouted_cable_count=8;
  const patch={encoding:'review-changes-v1',base_review_revision:'before',review_revision:'reset',topology_revision:'topology',group_count:3,segment_count:5,
    group_updates:[{index:2,value:group}],load_updates:[{edge_index:4,value:null}],summary};
  const merged=applyReviewChanges(review,patch);
  assert.equal(merged.groups[2].route,null);assert.equal(merged.loads.some(l=>l.id==='e4'),false);
  assert.equal(merged.routed_cable_count,6);assert.equal(merged.unrouted_cable_count,8);
});

test('storage-only updates leave route memberships unchanged and cache the new revision',()=>{
  const {before}=fixture(),review=decodeCableReview(before),{groups,loads,planning_segments,cables,cabinet_uids,...summary}=before;
  summary.review_revision='storage';
  const patch={encoding:'review-changes-v1',base_review_revision:'before',review_revision:'storage',topology_revision:'topology',group_count:3,segment_count:5,
    group_updates:[{index:0,value:{...before.groups[0],storage_assignment:{version:'storage-v1',extra_length_in:192}}}],load_updates:[],summary};
  const merged=applyReviewChanges(review,patch);
  assert.deepEqual(merged.groups[0].route,review.groups[0].route);
  assert.equal(merged.loads[0],review.loads[0]);assert.equal(merged.loads[1],review.loads[1]);
  const cached=decodeCableReview(encodeReviewSummary(merged));
  assert.equal(cached.review_revision,'storage');assert.equal(cached.groups[0].storage_assignment.extra_length_in,192);
});

test('stale, malformed and disconnected compact responses cannot corrupt the loaded review',()=>{
  const {before,patch}=fixture(),review=decodeCableReview(before),original=structuredClone(review);
  const corrupt=edit=>{const copy=structuredClone(patch);edit(copy);return copy;};
  for(const invalid of [corrupt(p=>p.base_review_revision='old'),corrupt(p=>p.topology_revision='old'),corrupt(p=>p.group_count=4),
    corrupt(p=>p.group_updates[0].index=-1),corrupt(p=>p.group_updates[0].value.uid='foreign'),corrupt(p=>p.group_updates.push(p.group_updates[0])),
    corrupt(p=>p.group_updates[0].value.route.edge_indices=[1,3]),corrupt(p=>p.group_updates[0].value.route.edge_indices=[-1]),
    corrupt(p=>p.load_updates[0].value.group_indices=[99]),corrupt(p=>p.load_updates[0].value.cable_count=999),
    corrupt(p=>p.load_updates[0].value.group_indices=[1,1]),corrupt(p=>p.load_updates=[]),corrupt(p=>p.load_updates[0].edge_index=99)]) {
    assert.throws(()=>applyReviewChanges(review,invalid));assert.deepEqual(review,original);
  }
  assert.throws(()=>applyReviewChanges({...review,review_revision:undefined},{...patch,base_review_revision:undefined}));
});

test('late responses reload current data once without resubmitting saved mutations',async()=>{
  const {before,after,patch}=fixture(),review=decodeCableReview(before),fresh=decodeCableReview(after);
  let reads=0;
  const fetchCurrent=async()=>{reads++;return fresh;};
  const merged=await resolveReviewMutation({updated_group_uids:['a'],review_patch:patch},review,fetchCurrent);
  assert.deepEqual(merged,fresh);assert.equal(reads,0);
  const current={...review,review_revision:'other-technician'};
  assert.equal(await resolveReviewMutation({updated_group_uids:['a'],review_patch:patch},current,fetchCurrent),fresh);
  assert.equal(reads,1);
  assert.equal(await resolveReviewMutation({updated_group_uids:['a'],review:fresh},current,fetchCurrent),fresh);
  assert.equal(reads,1,'Full fallback responses need no additional read');
  await assert.rejects(resolveReviewMutation({updated_group_uids:['a'],review_patch:patch},current,async()=>{throw new Error('offline');}),/Changes were saved/);
});
