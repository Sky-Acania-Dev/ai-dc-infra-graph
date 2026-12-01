import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import {storageChoices,storagePayload} from '../src/routing/storageAssignments.ts';
import {decodeCableReview,encodeReviewSummary} from '../src/routing/reviewEncoding.ts';

async function components(file) {
  const result=await build({entryPoints:[resolve(`src/routing/${file}.tsx`)],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent',define:{'import.meta.env':'{}'}});
  const module={exports:{}};
  new Function('require','module','exports',result.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
  return module.exports;
}
const {CableStoragePanel,StorageAssignmentSummary}=await components('CableStoragePanel');
const {CableStorageMarkers,storageMarkers}=await components('CableStorageMarkers');

function fixture() {
  const p=(x,tier=1)=>({node_id:`p${x}:${tier}`,x_in:x,y_in:382,tier,passage_band_uid:'central',cabinet_uid:null});
  const edge=(id,a,b,tier=1)=>({id,segment_id:'central-span',source:p(a,tier),target:p(b,tier),tier,edge_type:'PASSAGE',planar_length_in:b-a,label:'Central R1–2'});
  const planning_segments=[edge('e1',0,60),edge('e2',60,120),edge('upper',0,120,2)];
  const group=(uid,ids)=>({uid,count:64,cable_type:'LC',cable_class:'LC',cable_uids:[],manual_version:null,route_source:'DEFAULT',
    route:{method:'ASTAR',points:[p(0),p(60),p(120)],load_ids:ids,segment_ids:['central-span'],planar_length_in:120,vertical_transition_count:0,length_label:'Planar pathway length'}});
  const groups=[group('a',['e1','e2']),group('b',['e2'])];
  return {scope:'hall',topology_revision:'revision',groups,planning_segments,loads:[],cables:[]};
}
function saved(position=null,extra=null) {
  return {uid:'storage',kind:'SLACK_STORAGE',owner_kind:'PASSAGE',owner_uid:'central',tier:1,start_in:0,end_in:120,direction:1,
    position_in:position,extra_length_in:extra,notes:'Keep routes',version:'storage-v1',revision:1,updated_by:'tech',position_source:position===null?'UNSPECIFIED':'MANUAL',length_source:extra===null?'UNSPECIFIED':'MANUAL',status:'VALID',reason:null,label:'Central R1–2',covered_start_in:0,covered_end_in:120,load_ids:['e1','e2'],segment_ids:['central-span']};
}

test('storage candidates intersect actual used intervals and tiers across all selected groups',()=>{
  const review=fixture(),before=structuredClone(review),choices=storageChoices(review,review.groups);
  assert.equal(choices.length,1);
  assert.deepEqual([choices[0].tier,choices[0].minimumOffset,choices[0].maximumOffset],[1,60,120]);
  assert.equal(storageChoices(review,[{...review.groups[0],route:null}]).length,0);
  assert.equal(storageChoices(review,[]).length,0);
  const upper={...review.groups[1],route:{...review.groups[1].route,load_ids:['upper']}};
  assert.equal(storageChoices(review,[review.groups[0],upper]).length,0);
  const other={...review.groups[1],route:{...review.groups[1].route,load_ids:['e1']}};
  assert.equal(storageChoices(review,[{...review.groups[0],route:{...review.groups[0].route,load_ids:['e2']}},other]).length,0);
  assert.deepEqual(review,before);
});

test('storage payload keeps omitted dimensions unknown, parses feet/inches, and carries independent versions',()=>{
  const review=fixture(),choice=storageChoices(review,review.groups)[0];
  review.groups[0].storage_assignment=saved();review.groups[0].manual_version='manual-keep';
  const empty=storagePayload(review,review.groups,choice,'U_TURN','','','');
  assert.equal(empty.position_in,null);assert.equal(empty.extra_length_in,null);
  assert.deepEqual(empty.groups,[{group_uid:'a',expected_version:'storage-v1',expected_manual_version:'manual-keep'},{group_uid:'b',expected_version:null,expected_manual_version:null}]);
  assert.equal('segment_ids' in empty.groups[0],false,'Storage writes never submit replacement route chains');
  const measured=storagePayload(review,review.groups,choice,'SLACK_STORAGE',`6'-0"`,`16'-0"`,'Measured');
  assert.equal(measured.position_in,72);assert.equal(measured.extra_length_in,192);
  assert.equal(storagePayload(review,review.groups,choice,'SLACK_STORAGE','60','0','').extra_length_in,0);
  assert.deepEqual(storagePayload(review,review.groups,undefined,'SLACK_STORAGE','bad','bad','',true),{scope:'hall',topology_revision:'revision',groups:empty.groups,remove:true});
  assert.equal(review.groups[0].route.planar_length_in,120);
});

test('invalid local storage drafts cannot become write payloads',()=>{
  const review=fixture(),choice=storageChoices(review,review.groups)[0];
  for(const position of ['0','59','121','-1','1.5','2ft 15in','2147483648'])assert.throws(()=>storagePayload(review,review.groups,choice,'SLACK_STORAGE',position,'',''));
  for(const length of ['-1','1.5','2147483648'])assert.throws(()=>storagePayload(review,review.groups,choice,'SLACK_STORAGE','',length,''));
  assert.throws(()=>storagePayload(review,review.groups,undefined,'SLACK_STORAGE','','',''));
  assert.throws(()=>storagePayload(review,[review.groups[0],review.groups[0]],choice,'SLACK_STORAGE','','',''));
  assert.throws(()=>storagePayload(review,review.groups,choice,'SLACK_STORAGE','','','x'.repeat(2001)));
});

test('storage candidates do not bridge an unused portion of a physical segment',()=>{
  const review=fixture(),p=x=>({...review.planning_segments[0].source,x_in:x});
  review.planning_segments=[['a',0,30],['unused',30,90],['b',90,120]].map(([id,lo,hi])=>({...review.planning_segments[0],id,source:p(lo),target:p(hi),planar_length_in:hi-lo}));
  review.groups[0].route.load_ids=['a','b'];
  review.groups[1].route.load_ids=['a','unused','b'];
  const choices=storageChoices(review,review.groups);
  assert.deepEqual(choices.map(c=>[c.minimumOffset,c.maximumOffset]),[[0,30],[90,120]]);
  assert.throws(()=>storagePayload(review,review.groups,choices[0],'SLACK_STORAGE','60','',''));
});

test('overview cache preserves storage assignments and manual route chains',()=>{
  const review=fixture();review.groups=review.groups.slice(0,1);review.groups[0].storage_assignment=saved(72,192);
  review.groups[0].route_source='MANUAL';review.groups[0].manual_version='keep';
  const before=structuredClone(review),restored=decodeCableReview(encodeReviewSummary(review));
  assert.deepEqual(restored.groups[0].storage_assignment,before.groups[0].storage_assignment);
  assert.deepEqual(restored.groups[0].route,before.groups[0].route);
  assert.equal(restored.groups[0].manual_version,'keep');assert.deepEqual(review,before);
});

test('map badges aggregate groups, respect filters and tier visibility, and place known positions',()=>{
  const review=fixture();for(const group of review.groups)group.storage_assignment=saved(72,192);
  const markers=storageMarkers(review,review.groups,new Set([1]));
  assert.equal(markers.length,1);assert.equal(markers[0].groups.length,2);assert.equal(markers[0].edge.id,'e2');assert.equal(markers[0].fraction,.2);
  assert.equal(storageMarkers(review,[],new Set([1])).length,0);
  assert.equal(storageMarkers(review,review.groups,new Set([2])).length,0);
  review.groups[0].storage_assignment.status='NEEDS_REVIEW';
  assert.equal(storageMarkers(review,review.groups,new Set([1]))[0].groups.length,1);
  const html=renderToStaticMarkup(React.createElement(CableStorageMarkers,{review,groups:review.groups,tiers:new Set([1]),scale:1,data:{geometry:{bands:[],cabinet_rows:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x}}));
  assert.match(html,/cx="10" cy="72"/);assert.match(html,/Extra stored length 16&#x27;-0&quot; per cable/);
});

test('storage form and summaries expose unknown values, replacement scope and review warnings',()=>{
  const props={open:true,selected:[{count:64,storage_assignment:saved()}],choices:[],key:'',kind:'U_TURN',busy:false,position:'',extraLength:'',notes:'',canSave:false,canRemove:true};
  const html=renderToStaticMarkup(React.createElement(CableStoragePanel,{editor:props}));
  assert.match(html,/Hosting segment and tier/);assert.match(html,/Position along segment/);assert.match(html,/Extra stored length per cable/);
  assert.match(html,/Blank values remain unspecified/);assert.match(html,/Existing route chains stay unchanged/);
  assert.match(html,/Saving replaces the selected groups’ existing storage assignments only/);
  assert.match(html,/disabled="">Save storage assignment/);assert.match(html,/Remove selected storage assignments/);
  const unknown=renderToStaticMarkup(React.createElement(StorageAssignmentSummary,{value:saved()}));
  assert.match(unknown,/Position unspecified/);assert.match(unknown,/Extra length unspecified/);
  const invalid=renderToStaticMarkup(React.createElement(StorageAssignmentSummary,{value:{...saved(),status:'NEEDS_REVIEW',reason:'Route changed; reassign storage'}}));
  assert.match(invalid,/routing-error/);assert.match(invalid,/Route changed; reassign storage/);
});
