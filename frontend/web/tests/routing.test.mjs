import assert from "node:assert/strict";
import test from "node:test";
import {attachMapZoomEvents} from "../src/hooks/mapZoomEvents.ts";
import {preserveRackSelection} from "../src/hooks/mapSelectionGuard.ts";

test("multi-rack selections survive row, route, junction, attachment and background activations",()=>{
  const selected=new Set(['021','031']);
  const activate=(target,mode,modifiers={})=>{
    let stopped=false,prevented=false;
    const event={target:{closest:()=>target==='cabinet'?{}:null},...modifiers,
      preventDefault:()=>{prevented=true;},stopPropagation:()=>{stopped=true;}};
    preserveRackSelection(event,mode);
    if(!stopped){if(target==='cabinet')selected.add('801');else selected.clear();}
    return {stopped,prevented};
  };
  for(const mode of ['multi','remove'])for(const target of ['row','segment','junction','attachment','background']){
    assert.deepEqual(activate(target,mode),{stopped:true,prevented:true});
    assert.deepEqual([...selected],['021','031']);
  }
  for(const modifiers of [{shiftKey:true},{ctrlKey:true},{metaKey:true}]){
    assert.equal(activate('row','single',modifiers).stopped,true);
    assert.deepEqual([...selected],['021','031']);
  }
  assert.equal(activate('cabinet','multi').stopped,false);
  assert.deepEqual([...selected],['021','031','801']);
  assert.equal(activate('row','single').stopped,false,'Pointer still opens the row inspector');
  assert.equal(selected.size,0);
});

test("trackpad pinch is canceled only within the map and leaves outside page gestures untouched",()=>{
  const map=new EventTarget();map.getBoundingClientRect=()=>({left:100,top:50,width:400,height:300});
  const calls=[],cleanup=attachMapZoomEvents(map,(factor,point)=>calls.push({factor,point}));
  const wheel=(x,y,deltaY,ctrlKey=true,cancelable=true)=>Object.assign(new Event('wheel',{cancelable}),{clientX:x,clientY:y,deltaY,ctrlKey});
  const outside=wheel(99,100,-10);map.dispatchEvent(outside);
  assert.equal(outside.defaultPrevented,false);assert.equal(calls.length,0);
  const inside=wheel(250,150,-10);map.dispatchEvent(inside);
  assert.equal(inside.defaultPrevented,true);assert.equal(calls.length,1);
  assert.deepEqual(calls[0].point,{x:250,y:150});assert.ok(calls[0].factor<1);
  const zoomOut=wheel(250,150,10);map.dispatchEvent(zoomOut);assert.ok(calls[1].factor>1);
  const uninterruptible=wheel(250,150,-10,true,false);map.dispatchEvent(uninterruptible);
  assert.equal(calls.length,2,'Never apply map zoom alongside an uncancelable browser zoom');
  cleanup();const after=wheel(250,150,-10);map.dispatchEvent(after);assert.equal(after.defaultPrevented,false);assert.equal(calls.length,2);
});

test("plain cabinet maps preserve ordinary wheel scrolling while accepting trackpad pinch",()=>{
  const map=new EventTarget();map.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300});
  const calls=[],cleanup=attachMapZoomEvents(map,factor=>calls.push(factor),true);
  const wheel=ctrlKey=>Object.assign(new Event('wheel',{cancelable:true}),{clientX:100,clientY:100,deltaY:30,ctrlKey});
  const scroll=wheel(false);map.dispatchEvent(scroll);assert.equal(scroll.defaultPrevented,false);assert.equal(calls.length,0);
  const pinch=wheel(true);map.dispatchEvent(pinch);assert.equal(pinch.defaultPrevented,true);assert.equal(calls.length,1);
  cleanup();
});

test("Safari gestures zoom locally and do not double-apply touch-pointer pinch",()=>{
  const map=new EventTarget();map.getBoundingClientRect=()=>({left:100,top:50,width:400,height:300});
  const calls=[],cleanup=attachMapZoomEvents(map,factor=>calls.push(factor));
  const gesture=(type,scale,x=150)=>Object.assign(new Event(type,{cancelable:true}),{scale,clientX:x,clientY:100});
  const outside=gesture('gesturestart',1,50);map.dispatchEvent(outside);assert.equal(outside.defaultPrevented,false);
  const start=gesture('gesturestart',1);map.dispatchEvent(start);assert.equal(start.defaultPrevented,true);
  map.dispatchEvent(gesture('gesturechange',2));assert.deepEqual(calls,[.5]);
  const pointer=id=>Object.assign(new Event('pointerdown'),{pointerId:id,pointerType:'touch',clientX:150,clientY:100});
  map.dispatchEvent(pointer(1));map.dispatchEvent(pointer(2));
  const touchChange=gesture('gesturechange',3);map.dispatchEvent(touchChange);
  assert.equal(touchChange.defaultPrevented,true);assert.deepEqual(calls,[.5]);
  map.dispatchEvent(gesture('gestureend',3));map.dispatchEvent(gesture('gesturechange',4));assert.deepEqual(calls,[.5]);
  cleanup();
});
import { filterCableDetailsByType } from "../src/components/cableTypeDetails.ts";

test("clicking a cable type keeps only exact matches and corrects the displayed count", () => {
  const cables = [
    {uid: "lc", cable_type: "LC"}, {uid: "lc-duplex", cable_type: "LC UPC Duplex SMF(OS2)"}, {uid: "mpo", cable_type: "MPO"},
  ];
  const response = {source_cabinet_uid: "FDP-A1", target_cabinet_uid: "079", cables, total_cables: 3, offset: 0, limit: 3, has_more: false};
  const filtered = filterCableDetailsByType(response, "LC UPC Duplex SMF(OS2)");
  assert.deepEqual(filtered.cables.map(cable => cable.uid), ["lc-duplex"]);
  assert.equal(filtered.total_cables, 1);
  assert.equal(filtered.source_cabinet_uid, "FDP-A1");
  assert.equal(response.cables.length, 3);
  assert.equal(filterCableDetailsByType(response), response, "View cables continues to show all types");
  assert.equal(filterCableDetailsByType(response, "CAT6").total_cables, 0);
});

test("device cable counts apply the same exact type filter", () => {
  const result = filterCableDetailsByType({source_device_uid: "A:U1", target_device_uid: "B:U2", cables: [
    {uid: "match", cable_type: "CAT6"}, {uid: "other", cable_type: "LC"},
  ]}, "CAT6");
  assert.deepEqual(result.cables.map(cable => cable.uid), ["match"]);
  assert.equal(result.target_device_uid, "B:U2");
});
import { defaultPairGrid, layoutPairGrid } from "../src/routing/pairGridLayout.ts";
import { sectionColumn, sectionRackPairs } from "../src/routing/sectionRackPairs.ts";
import { clearCableTypeRules, placeCableTypeGrid, rulesForCableType, sectionCableTypes, setCableTypeRules } from "../src/routing/sectionCableTypes.ts";
import { formatInches, formatDerivedInches, parseInches, formatMillimeters } from "../src/routing/dimensions.ts";
import { placeRoutingCabinets } from "../src/routing/cabinetPlacement.ts";
import { conceptualLayout } from "../src/routing/conceptualLayout.ts";
import { conceptualSegments, annotationFor, rowName, passageName } from "../src/routing/conceptualSegments.ts";
import { segmentTierModel } from "../src/routing/segmentTierModel.ts";
import { sectionDirections, sectionView } from "../src/routing/sectionDirections.ts";
import { collectPlacementCables, filterCableMembers } from "../src/routing/segmentCableMembers.ts";
import { projectReviewPoint, reviewConnector, reviewGroupsForPart, visibleLine } from "../src/routing/cableReviewProjection.ts";
import { schematicViewport } from "../src/routing/schematicViewport.ts";
import { loadRoutingCableTable } from "../src/routing/routingCableDetails.ts";
import { ManualRouteEngine } from "../src/routing/manualRouteEngine.ts";
import { planSharedRoute, requiredRouteSegment, validatedBatchGroups, sharedRouteCacheKey, shortestRouteDrafts } from "../src/routing/sharedRoutePlanner.ts";
import { reviewPairKey, rackPairCards, focusedRouteGroups, routeActionLabel } from "../src/routing/rackPairRoutes.ts";
import { decodeCableReview,encodeReviewSummary } from "../src/routing/reviewEncoding.ts";
import {validSummary,layoutSignature,SUMMARY_MAX_AGE_MS,SummaryLoadGate,readReviewSummary,writeReviewSummary} from "../src/routing/reviewSummaryCache.ts";
import {physicalJunctions,physicalPlanningTargets,junctionHitTargets} from "../src/routing/physicalTargets.ts";
import {filterSummaryGroups, toggleCableLegend} from "../src/routing/routingSummaryFilter.ts";
import {sectionGroupCounts} from "../src/routing/sectionGroupCounts.ts";
import {orderProblem,rackOrderedUnits,orderDraft,rackOrderDirection,defaultRackBasis} from "../src/routing/bundleOrdering.ts";

test("phone aspect ratios retain routes in the visible area beyond the SVG viewBox", () => {
  const view = {x: 0, y: 100, w: 1200, h: 1000};
  const portrait = schematicViewport(view, 360, 600);
  assert.equal(portrait.scale, .3);
  assert.deepEqual(portrait.viewport, {x: 0, y: -400, w: 1200, h: 2000});
  const above = {x: 300, y: -200}, below = {x: 300, y: 1400};
  for (const point of [above, below]) {
    assert.equal(visibleLine(point, point, view), false);
    assert.equal(visibleLine(point, point, portrait.viewport), true);
  }
  const landscape = schematicViewport(view, 720, 300);
  assert.equal(landscape.scale, .3);
  assert.deepEqual(landscape.viewport, {x: -600, y: 100, w: 2400, h: 1000});
  for (const x of [-300, 1500]) assert.equal(visibleLine({x, y: 300}, {x, y: 400}, landscape.viewport), true);
  assert.equal(visibleLine({x: 2500, y: 300}, {x: 2500, y: 400}, landscape.viewport), false);
});

test("height-only resizing, panning and zooming keep screen bounds centered on the requested view", () => {
  const view = {x: -300, y: -250, w: 600, h: 500};
  const shorter = schematicViewport(view, 360, 150), taller = schematicViewport(view, 360, 600);
  assert.equal(shorter.scale, .3);
  assert.equal(taller.scale, .6);
  assert.deepEqual(shorter.viewport, {x: -600, y: -250, w: 1200, h: 500});
  assert.deepEqual(taller.viewport, {x: -300, y: -500, w: 600, h: 1000});
  assert.deepEqual(schematicViewport(view, 600, 500).viewport, view);
  assert.deepEqual(schematicViewport(view, 0, 0), {scale: 1, viewport: view});
});

test("bundle ordering flips relative rack positions with stable units and multi-cell footprints",()=>{
  const units=[{kind:'RACK_PAIR',unit_uid:'a',source_rack_position:9,destination_rack_position:1,layer:1,position:1,slot_width:2,slot_height:1},
    {kind:'CABLE_LIST',unit_uid:'b',cable_uids:['real-1','real-2'],source_rack_position:2,destination_rack_position:8,layer:1,position:3,slot_width:2,slot_height:2}];
  const before=JSON.stringify(units);
  const ascending=rackOrderedUnits(units,'source',false,12,8),descending=rackOrderedUnits(units,'source',true,12,8);
  assert.equal(ascending[0].unit_uid,'b');assert.equal(descending[0].unit_uid,'a');
  assert.equal(rackOrderDirection(ascending,'source'),'ASC');assert.equal(rackOrderDirection(descending,'source'),'DESC');
  assert.equal(defaultRackBasis(units.map(u=>({...u,source_rack_position:1})),'source'),'destination');
  assert.equal(ascending[1].position,3);assert.equal(orderProblem(ascending,12,8),null);
  assert.equal(rackOrderedUnits(units,'destination',false,12,8)[0].unit_uid,'a');
  assert.equal(JSON.stringify(units),before);
  assert.deepEqual(ascending.find(u=>u.unit_uid==='b').cable_uids,['real-1','real-2']);
});

test("invalid sectional drafts are detected locally and metadata cannot leak into writes",()=>{
  const a={kind:'CABLE_LIST',cable_uids:['actual-1'],unit_uid:'a',resolved_label:'Actual group',review_group_uid:'group',layer:1,position:1,slot_width:2,slot_height:1};
  assert.match(orderProblem([a,{...a,unit_uid:'b',cable_uids:['actual-2'],position:2}],12,8),/overlap/);
  assert.match(orderProblem([{...a,position:12}],12,8),/outside/);
  assert.match(orderProblem([{...a,layer:1.5}],12,8),/outside/);
  assert.match(orderProblem([a,{...a,unit_uid:'b',position:4}],12,8),/cable ID/);
  const payload=orderDraft({version:'v1',grid_columns:12,grid_rows:8,units:[a]});
  assert.equal(payload.expected_version,'v1');assert.equal('unit_uid' in payload.units[0],false);assert.equal('review_group_uid' in payload.units[0],false);
  assert.deepEqual(payload.units[0].cable_uids,['actual-1']);
});

test("derived curve radii retain half inches without relaxing persisted dimensions",()=>{
  assert.equal(formatDerivedInches(10.5),'10.5 in');
  assert.equal(formatDerivedInches(24),`2'-0"`);
  assert.throws(()=>formatInches(10.5));
  assert.throws(()=>parseInches('10.5'));
  assert.throws(()=>formatDerivedInches(Number.NaN));
});

test("dense junction hit areas never overlap neighboring stations or passage columns",()=>{
  const nodes=[{id:'a',x_in:0,y_in:0,tier:1},{id:'b',x_in:1,y_in:0,tier:1},{id:'c',x_in:0,y_in:1,tier:1}];
  const before=structuredClone(nodes);
  const targets=junctionHitTargets(physicalJunctions(nodes,new Set([1])),n=>({x:n.y_in*4,y:n.x_in*5}),.1);
  for(const a of targets)for(const b of targets)if(a.id!==b.id){
    assert.ok(a.hitRadius+b.hitRadius<Math.hypot(a.point.x-b.point.x,a.point.y-b.point.y));
  }
  assert.ok(targets.every(t=>t.hitRadius>0&&t.hitRadius<=80));
  assert.deepEqual(nodes,before);
});

test("legend clicks isolate, add, and remove individual cable types", () => {
  const first = toggleCableLegend(null, "LC", false);
  assert.deepEqual(first, ["LC"]);
  const both = toggleCableLegend(first, "FDP_MEGA_TRUNK", true);
  assert.deepEqual(both, ["LC", "FDP_MEGA_TRUNK"]);
  assert.deepEqual(toggleCableLegend(both, "LC", false), ["FDP_MEGA_TRUNK"]);
  assert.deepEqual(toggleCableLegend(both, "FDP_MEGA_TRUNK", true), ["LC"]);
  assert.deepEqual(toggleCableLegend(both, "CAT6", false), ["CAT6"]);
  assert.equal(toggleCableLegend(first, "LC", false), null);
  assert.deepEqual(toggleCableLegend(null, "OTHER", true), ["OTHER"]);
  assert.deepEqual(first, ["LC"]);
});

test("legend filters isolate disjoint cable colors and intersect status, pair, cabinet and pathway filters", () => {
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'801',destination_cabinet_id:'811'};
  const group=(uid,cable_class,route_source='DEFAULT',route={})=>({...base,uid,cable_class,route_source,route});
  const groups=[group('lc','LC'),group('cross-lc','CROSS_SECTION_LC'),group('lc-trunk','LC_TRUNK_T2_T1_RO'),group('mpo','MPO','MANUAL'),group('trunk','MPO_TRUNK_T2_T1_RO'),group('unrouted-lc','LC','DEFAULT',null),group('other',null)];
  const snapshot=structuredClone(groups),ids=groups=>groups.map(g=>g.uid);
  assert.deepEqual(ids(filterSummaryGroups(groups,null,['LC'])),['lc','unrouted-lc']);
  assert.deepEqual(ids(filterSummaryGroups(groups,'ROUTED',['LC'])),['lc']);
  assert.deepEqual(ids(filterSummaryGroups(groups,'UNROUTED',['LC'])),['unrouted-lc']);
  assert.deepEqual(ids(filterSummaryGroups(groups,null,['MPO'])),['mpo']);
  assert.deepEqual(ids(filterSummaryGroups(groups,'ROUTED',['LC_TRUNK_T2_T1_RO'])),['lc-trunk']);
  assert.deepEqual(ids(filterSummaryGroups(groups,null,['OTHER'])),['other']);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,null,undefined,null,null,['LC'])),['lc','unrouted-lc']);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,reviewPairKey(groups[0]),undefined,null,'DEFAULT',['MPO'])),[]);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,null,new Set(['a']),null,'MANUAL',['MPO'])),['mpo']);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,null,undefined,new Set(['lc','mpo']),null,['LC'])),['lc']);
  assert.deepEqual(ids(focusedRouteGroups(groups,'mpo',null,undefined,null,null,['LC'])),[]);
  assert.deepEqual(ids(filterSummaryGroups(groups,'ROUTED',['LC','MPO'])),['lc','mpo']);
  const eligible=filterSummaryGroups(groups,null,['LC']);
  assert.deepEqual(ids(rackPairCards(eligible,eligible,reviewPairKey(groups[0]))[0].groups),['lc','unrouted-lc']);
  assert.deepEqual(groups,snapshot);
});

test("section badges count distinct endpoint groups, not cables, edges or cabinet-name prefixes", () => {
  const cabinets=[{cabinet_uid:'not-a-hall:801',data_hall_id:'DH1-1'}, {cabinet_uid:'b',data_hall_id:'DH1-1'},
    {cabinet_uid:'c',data_hall_id:'DH1-3'}];
  const data={cabinets,geometry:{sections:Array.from({length:5},(_,i)=>({data_hall_id:`DH1-${i+1}`}))}};
  const group=(uid,a,b,route_source='DEFAULT',route={})=>({uid,source_cabinet_uid:a,destination_cabinet_uid:b,count:10000,route_source,route});
  const groups=[group('within','not-a-hall:801','b'),group('cross','b','c','MANUAL'),group('unrouted','c','c','DEFAULT',null),group('unknown','unmapped','missing')];
  const counts=sectionGroupCounts(data,[...groups,groups[1]]);
  assert.deepEqual([...counts],[['DH1-1',2],['DH1-2',0],['DH1-3',2],['DH1-4',0],['DH1-5',0]]);
  assert.deepEqual([...sectionGroupCounts(data,filterSummaryGroups(groups,'UNROUTED'))].map(([,n])=>n),[0,0,1,0,0]);
  assert.deepEqual([...sectionGroupCounts(data,filterSummaryGroups(groups,'MANUAL'))].map(([,n])=>n),[1,0,1,0,0]);
  assert.deepEqual([...sectionGroupCounts(data,focusedRouteGroups(groups,null,null,new Set(['not-a-hall:801'])))].map(([,n])=>n),[1,0,0,0,0]);
  assert.deepEqual([...sectionGroupCounts(data,[])].map(([,n])=>n),[0,0,0,0,0]);
});

test("summary filters match route counts, retain invalid manuals, and intersect every map focus", () => {
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'801',destination_cabinet_id:'811'};
  const groups=[{...base,uid:'default',route:{},route_source:'DEFAULT',count:10},
    {...base,uid:'manual',route:{},route_source:'MANUAL',count:2},
    {...base,uid:'invalid-manual',route:null,route_source:'MANUAL',count:3},
    {...base,uid:'unrouted',route:null,route_source:'DEFAULT',count:7}];
  const snapshot=structuredClone(groups);
  const ids=groups=>groups.map(g=>g.uid);
  assert.deepEqual(ids(filterSummaryGroups(groups,'ROUTED')),['default','manual']);
  assert.deepEqual(ids(filterSummaryGroups(groups,'UNROUTED')),['invalid-manual','unrouted']);
  assert.deepEqual(ids(filterSummaryGroups(groups,'DEFAULT')),['default']);
  assert.deepEqual(ids(filterSummaryGroups(groups,'MANUAL')),['manual','invalid-manual']);
  assert.equal(filterSummaryGroups(groups,null),groups);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,null,undefined,null,'DEFAULT')),['default']);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,reviewPairKey(groups[0]),undefined,null,'MANUAL')),['manual','invalid-manual']);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,null,new Set(['a']),null,'ROUTED')),['default','manual']);
  assert.deepEqual(ids(focusedRouteGroups(groups,'manual',null,undefined,null,'DEFAULT')),[]);
  assert.deepEqual(ids(focusedRouteGroups(groups,null,null,undefined,new Set(['manual','invalid-manual']),'UNROUTED')),['invalid-manual']);
  const eligible=filterSummaryGroups(groups,'DEFAULT');
  assert.deepEqual(ids(rackPairCards(eligible,eligible,reviewPairKey(groups[0]))[0].groups),['default']);
  assert.deepEqual(groups,snapshot,'Filtering must not modify routes or saved manual assignments');
});

test("physical targets combine plan locations without merging distinct tier openings", () => {
  const p=(x,tier)=>({id:`${x}:${tier}`,x_in:x,y_in:382,tier});
  assert.equal(physicalJunctions([p(0,1),p(0,2),p(0,3),p(120,1)],new Set([1,2,3])).length,2);
  assert.deepEqual(physicalJunctions([p(0,1),p(0,2),p(0,3)],new Set([2]))[0].members.map(p=>p.tier),[2]);
  const horizontal=[1,2,3].map(tier=>({id:`e${tier}`,segment_id:'physical',edge_type:'PASSAGE',source:p(0,tier),target:p(120,tier)}));
  const openings=[{id:'v12',edge_type:'VERTICAL',vertical_transition_uid:'opening12',source:p(0,1),target:p(0,2)},{id:'v23',edge_type:'VERTICAL',vertical_transition_uid:'opening23',source:p(0,2),target:p(0,3)}];
  const result=physicalPlanningTargets([...horizontal,...openings],new Set([1,2,3]));
  assert.deepEqual(result.map(t=>t.members.length),[3,1,1]);
});

test("physical segment and junction inspection include all tiers without unrelated cables", () => {
  const p=(x,tier)=>({x_in:x,y_in:382,tier});
  const group=(uid,tier,segment='physical')=>({uid,route:{segment_ids:[segment],points:[p(0,tier),p(120,tier)]}});
  const review={groups:[group('bottom',1),group('middle',2),group('top',3),{uid:'away',route:{segment_ids:['elsewhere'],points:[p(240,1),p(360,1)]}}],loads:[]};
  assert.deepEqual(reviewGroupsForPart(review,'physical',null,null).map(g=>g.uid),['bottom','middle','top']);
  assert.deepEqual(reviewGroupsForPart(review,null,null,null,p(0,1)).map(g=>g.uid),['bottom','middle','top']);
});

test("manual physical clicks choose a reachable tier locally and keep one undo action", () => {
  const {segments,group,draft}=manualFixture();
  const unavailable={...segments[2],id:'upper',source:{...segments[2].source,tier:2},target:{...segments[2].target,tier:2}};
  const engine=new ManualRouteEngine([...segments,unavailable]);
  const oldFetch=globalThis.fetch;globalThis.fetch=()=>assert.fail('No request during physical pathway selection');
  try {
    const result=engine.connectPhysicalSegment(group,draft,['upper','n-ne']);
    assert.equal(result.segment.id,'n-ne');
    assert.deepEqual(result.draft.checkpoints,[0]);
    assert.equal(result.bridge.vertical_transition_count,0);
    assert.throws(()=>engine.connectPhysicalSegment(group,draft,['upper']),/No visible tier/);
  } finally {globalThis.fetch=oldFetch;}
});

test("physical manual targets prefer fewer tier changes and require an actual opening for another tier", () => {
  const {segments,group,draft}=manualFixture(), base=segments.find(e=>e.id === 'n-ne');
  const upper={...base,id:'upper',source:{...base.source,tier:2},target:{...base.target,tier:2},tier:2};
  const opening={id:'opening',segment_id:'opening',label:'Physical T1-T2 opening',source:base.source,target:upper.source,
    edge_type:'VERTICAL',lower_tier:1,upper_tier:2,tier:null,vertical_transition_uid:'hole',planar_length_in:0};
  const engine=new ManualRouteEngine([...segments,upper,opening]);
  assert.equal(engine.connectPhysicalSegment(group,draft,['upper','n-ne']).segment.id,'n-ne');
  const changed=engine.connectPhysicalSegment(group,draft,['upper']);
  assert.equal(changed.segment.id,'upper');
  assert.ok(changed.draft.ids.includes('opening'));
  assert.equal(changed.bridge.vertical_transition_count,1);
  assert.equal(opening.planar_length_in,0);
});

test("full inventory hydrates indexed tier paths without fetching individual cables", () => {
  const {segments} = manualFixture();
  const group = {uid:'g',source_cabinet_uid:'source',destination_cabinet_uid:'destination',cable_uids:[],count:9000,
    route:{method:'ASTAR',start:segments[0].source,edge_indices:[0,1,2,4],planar_length_in:30,vertical_transition_count:0,length_label:'Planar pathway length'}};
  const wire = {encoding:'indexed-v1',scope:'hall',planning_segments:segments,groups:[group],cables:[],loads:[{edge_index:0,group_indices:[0],cable_classes:['LC'],cable_count:9000}]};
  const original = structuredClone(wire), result = decodeCableReview(wire);
  assert.deepEqual(result.groups[0].route.load_ids,['s-i','i-n','n-ne','ne-end']);
  assert.equal(result.groups[0].route.points.length,5);
  assert.equal(result.groups[0].route.points[1],segments[0].target);
  assert.deepEqual(result.loads[0].group_uids,['g']);
  assert.deepEqual(result.cables,[]);
  assert.deepEqual(wire,original);
  assert.throws(()=>decodeCableReview({...wire,groups:[{...group,route:{...group.route,edge_indices:[2]}}]}),/disconnected/);
});

test("full inventory detail loads exactly the selected actual rack pair and type on demand", async () => {
  const calls=[];
  const result=await loadRoutingCableTable({source:'801',target:'811',cableType:'LC',inventoryCables:[],wholePair:['rack-801','rack-811']},async(a,b)=>{calls.push([a,b]); return {cables:[{uid:'actual-lc',cable_type:'LC',progress:{ran:'Complete'}},{uid:'actual-cat6',cable_type:'CAT6'}]};});
  assert.deepEqual(calls,[['rack-801','rack-811']]);
  assert.deepEqual(result.cables.map(c=>c.uid),['actual-lc']);
  assert.deepEqual(result.cables[0].progress,{ran:'Complete'});
});

test("rack-pair focus includes every type even when the selected segment carries only one", () => {
  const base={source_cabinet_uid:'rack-801',destination_cabinet_uid:'rack-811',source_cabinet_id:'801',destination_cabinet_id:'811',route_source:'DEFAULT'};
  const cat6={...base,uid:'cat6',cable_type:'CAT6a'}, lc={...base,uid:'lc',cable_type:'LC'}, mpo={...base,uid:'mpo',cable_type:'MPO'};
  const other={...base,uid:'other',destination_cabinet_uid:'rack-820',destination_cabinet_id:'820'};
  const all=[cat6,lc,mpo,other], key=reviewPairKey(cat6);
  assert.equal(reviewPairKey({...lc,source_cabinet_uid:base.destination_cabinet_uid,destination_cabinet_uid:base.source_cabinet_uid}),key);
  assert.deepEqual(rackPairCards([cat6],all,key).map(p=>[p.label,p.groups.map(g=>g.uid)]),[['801 ↔ 811',['cat6','lc','mpo']]]);
  assert.equal(rackPairCards([other],all,key)[0].key,key);
  assert.deepEqual(focusedRouteGroups(all,null,key).map(g=>g.uid),['cat6','lc','mpo']);
  assert.deepEqual(focusedRouteGroups(all,'lc',key).map(g=>g.uid),['lc']);
  assert.deepEqual(focusedRouteGroups(all,null,null),[]);
  assert.equal(routeActionLabel([cat6,lc]),'Set route');
  assert.equal(routeActionLabel([cat6,{...lc,route_source:'MANUAL'}]),'Change route');
});

test("rack-pair focus preserves natural list ordering and every page's membership",()=>{
  const groups=Array.from({length:95},(_,i)=>({uid:`g-${i}`,source_cabinet_uid:`rack-${i+1}`,destination_cabinet_uid:'fdp',
    source_cabinet_id:String(i+1).padStart(3,'0'),destination_cabinet_id:'885',cable_type:'LC'}));
  const keys=cards=>cards.map(card=>card.key);
  const baseline=rackPairCards(groups,groups,null);
  for(const index of [3,39,40,73,94]) {
    const focused=rackPairCards(groups,groups,reviewPairKey(groups[index]));
    assert.deepEqual(keys(focused),keys(baseline));
    assert.deepEqual(keys(focused.slice(40,80)),keys(baseline.slice(40,80)));
  }
  assert.deepEqual(baseline.slice(0,3).map(card=>card.label),['001 ↔ 885','002 ↔ 885','003 ↔ 885']);
});

test("cabinet focus keeps the union of incoming and outgoing groups and clears with selection", () => {
  const group=(uid,a,b)=>({uid,source_cabinet_uid:a,destination_cabinet_uid:b});
  const groups=[group('outgoing','801','811'),group('incoming','820','801'),group('second','021','031'),group('unrelated','100','110')];
  assert.deepEqual(focusedRouteGroups(groups,null,null,new Set(['801'])).map(g=>g.uid),['outgoing','incoming']);
  assert.deepEqual(focusedRouteGroups(groups,null,null,new Set(['801','031'])).map(g=>g.uid),['outgoing','incoming','second']);
  assert.deepEqual(focusedRouteGroups(groups,null,null,new Set(['missing'])),[]);
  assert.deepEqual(focusedRouteGroups(groups,null,null,new Set()),[]);
  assert.deepEqual(focusedRouteGroups(groups,'second',null,new Set(['801'])).map(g=>g.uid),['second']);
});

function manualFixture() {
  const point = (name, x, y, tier = 1, cabinet = null) => ({node_id: `${name}-T${tier}`, x_in: x, y_in: y, tier, cabinet_uid: cabinet, passage_band_uid: cabinet ? null : name, passage_code: name});
  const s = point('S', 0, 5, 1, 'source'), i = point('I', 0, 3, 1, 'middle'), n = point('NORTH', 0, 0), c = point('CENTRAL', 0, 10), ne = point('NORTH', 20, 0), ce = point('CENTRAL', 20, 10), end = point('E', 20, 5, 1, 'destination');
  const edge = (id, source, target) => ({id, segment_id: id, source, target, edge_type: 'PASSAGE', tier: source.tier, planar_length_in: Math.abs(source.x_in-target.x_in)+Math.abs(source.y_in-target.y_in), label: id, vertical_transition_uid: null});
  const segments = [edge('s-i', s, i), edge('i-n', i, n), edge('n-ne', n, ne), edge('n-tail', n, point('tail',0,-5)), edge('ne-end', ne, end), edge('s-c', s, c), edge('c-ce', c, ce), edge('ce-end', ce, end)];
  return {segments, group: {uid:'g',source_cabinet_uid:'source',destination_cabinet_uid:'destination'}, draft:{ids:[],checkpoints:[],startTier:1,endTier:1}};
}

test('explicit shortest-path reset discards saved detours and maneuvers only in the local draft',()=>{
  const {segments,group,draft}=manualFixture(),c=segments.find(e=>e.id==='s-c').target;
  segments.push({id:'extra',segment_id:'extra',label:'Storage tray',tier:1,edge_type:'PASSAGE',source:c,target:{...c,node_id:'storage-end',y_in:15},planar_length_in:5});
  const engine=new ManualRouteEngine(segments);
  group.route=planSharedRoute(engine,group,draft,[{...requiredRouteSegment(engine,['extra']),id:'old-turn',kind:'U_TURN'}]).path;
  group.route_source='MANUAL';group.manual_version='prior-version';
  const before=JSON.stringify(group),initial=planSharedRoute(engine,group,draft,[]);
  assert.deepEqual(initial.path,group.route,'Reopening still preserves the complete manual route');
  const reset=shortestRouteDrafts([group],{g:{...draft,ids:group.route.load_ids,maneuvers:group.route.maneuvers}});
  const proposal=planSharedRoute(engine,group,reset.g,[]);
  assert.equal(engine.isComplete(group,proposal.draft),true);
  assert.ok(proposal.path.planar_length_in<group.route.planar_length_in);
  assert.equal(proposal.path.maneuvers,undefined);assert.ok(!proposal.path.load_ids.includes('extra'));
  assert.notEqual(sharedRouteCacheKey(group,draft,[]),sharedRouteCacheKey(group,reset.g,[]));
  const update=validatedBatchGroups(engine,[group],{g:proposal.draft},{g:'prior-version'})[0];
  assert.equal(update.expected_version,'prior-version');assert.equal(update.maneuvers,undefined);
  assert.equal('routeBasis' in update,false,'The local reset flag is never sent as a persistence field');
  assert.equal(JSON.stringify(group),before,'Reset/cancel never mutates the loaded saved assignment');
});

test('batch shortest reset preserves each rack pair and its independently selected endpoint tiers',()=>{
  const {segments,group,draft}=manualFixture();
  const upper=segments.map(e=>({...e,id:e.id+'-T2',tier:2,source:{...e.source,tier:2,node_id:e.source.node_id+'-T2'},target:{...e.target,tier:2,node_id:e.target.node_id+'-T2'}}));
  const engine=new ManualRouteEngine([...segments,...upper]);
  const second={...group,uid:'second',source_cabinet_uid:'middle'};
  const drafts=shortestRouteDrafts([group,second],{g:{...draft,startTier:2,endTier:2},second:draft});
  const first=planSharedRoute(engine,group,drafts.g,[]),other=planSharedRoute(engine,second,drafts.second,[]);
  assert.ok(first.path.points.every(p=>p.tier===2));assert.ok(other.path.points.every(p=>p.tier===1));
  assert.equal(first.path.points[0].cabinet_uid,'source');assert.equal(other.path.points[0].cabinet_uid,'middle');
  assert.equal(validatedBatchGroups(engine,[group,second],{g:first.draft,second:other.draft},{g:'first-version',second:'second-version'}).length,2);
});

test('shortest reset cannot invent an unavailable tier or produce a saveable incomplete route',()=>{
  const {segments,group,draft}=manualFixture(),engine=new ManualRouteEngine(segments);
  const drafts=shortestRouteDrafts([group],{g:{...draft,startTier:3,endTier:3}});
  assert.throws(()=>planSharedRoute(engine,group,drafts.g,[]),/endpoints need enabled/);
  assert.throws(()=>validatedBatchGroups(engine,[group],drafts,{g:null}),/endpoints need enabled|Complete every/);
});

test('tier-only batches are complete without choosing any required segment',()=>{
  const {segments,group,draft}=manualFixture();
  const upper=segments.map(e=>({...e,id:e.id+'-T2',tier:2,source:{...e.source,tier:2,node_id:e.source.node_id+'-T2'},target:{...e.target,tier:2,node_id:e.target.node_id+'-T2'}}));
  const engine=new ManualRouteEngine([...segments,...upper]);
  group.route=engine.preview(group,draft).suggestion;group.route_source='MANUAL';group.manual_version='keep';
  const before=JSON.stringify(group);
  const next=planSharedRoute(engine,group,{...draft,startTier:2,endTier:2},[]);
  assert.equal(engine.isComplete(group,next.draft),true);
  assert.ok(next.path.points.every(p=>p.tier===2));
  assert.deepEqual(next.path.load_ids,group.route.load_ids.map(id=>id+'-T2'));
  assert.equal(validatedBatchGroups(engine,[group],{g:next.draft},{g:'keep'}).length,1);
  assert.equal(JSON.stringify(group),before);
});

test('unchanged tier-only proposals keep each manual path and do not share an unsafe rack-pair cache entry',()=>{
  const {segments,group,draft}=manualFixture(),engine=new ManualRouteEngine(segments);
  const a={...group,route:engine.path(engine.endpoint('source',1),['s-i','i-n','n-ne','ne-end'])};
  const b={...group,uid:'b',route:engine.path(engine.endpoint('source',1),['s-c','c-ce','ce-end'])};
  assert.notEqual(sharedRouteCacheKey(a,draft,[]),sharedRouteCacheKey(b,draft,[]));
  assert.deepEqual(planSharedRoute(engine,a,draft,[]).path.load_ids,a.route.load_ids);
  assert.deepEqual(planSharedRoute(engine,b,draft,[]).path.load_ids,b.route.load_ids);
});

test('an off-route U-turn returns opposite flow and can revisit an earlier required segment',()=>{
  const {segments,group,draft}=manualFixture();
  const c=segments.find(e=>e.id==='s-c').target;
  segments.push({id:'extra',segment_id:'extra',label:'Extra storage tray',tier:1,edge_type:'PASSAGE',source:c,target:{...c,node_id:'storage-end',y_in:15},planar_length_in:5});
  const engine=new ManualRouteEngine(segments);
  const turn={...requiredRouteSegment(engine,['extra']),id:'turn-1',kind:'U_TURN',position:'2 in',extraLength:'8\'-0"'};
  const stops=[{...requiredRouteSegment(engine,['s-c']),id:'outbound'},turn,{...requiredRouteSegment(engine,['s-c']),id:'return'}];
  const result=planSharedRoute(engine,group,draft,stops);
  assert.deepEqual(result.draft.ids.slice(0,4),['s-c','extra','extra','s-c']);
  assert.equal(engine.isComplete(group,result.draft),true);
  assert.equal(result.path.planar_length_in,50);
  assert.equal(result.path.extra_stored_length_in,96);
  assert.equal(result.draft.maneuvers[0].position_in,2);
  assert.equal(result.path.points[2].y_in,15);assert.equal(result.path.points[3].y_in,10);
  const payload=validatedBatchGroups(engine,[group],{g:result.draft},{g:null})[0];
  assert.equal(payload.maneuvers[0].kind,'U_TURN');assert.equal(payload.maneuvers[0].extra_length_in,96);
  assert.throws(()=>engine.validate(group,{...result.draft,maneuvers:[]}),/loop|backtrack/);
  assert.throws(()=>planSharedRoute(engine,group,draft,stops.map(item=>item.id==='turn-1'?{...item,kind:'SLACK_STORAGE'}:item)),/No loop-free route/);
  const other={...group,uid:'other-pair',source_cabinet_uid:'middle'};
  const otherRoute=planSharedRoute(engine,other,draft,stops);
  assert.equal(engine.isComplete(other,otherRoute.draft),true);
  assert.notDeepEqual(otherRoute.draft.ids,result.draft.ids);
});

test('off-route slack storage uses an alternate through path without reversing flow',()=>{
  const {segments,group,draft}=manualFixture(),engine=new ManualRouteEngine(segments);
  group.route=engine.preview(group,draft).suggestion;
  assert.ok(!group.route.load_ids.includes('n-ne'));
  const stop={...requiredRouteSegment(engine,['n-ne']),id:'slack-outside-current-route',kind:'SLACK_STORAGE'};
  const result=planSharedRoute(engine,group,draft,[stop]);
  assert.ok(result.path.load_ids.includes('n-ne'));
  assert.equal(new Set(result.path.load_ids).size,result.path.load_ids.length);
  assert.equal(result.path.maneuvers[0].kind,'SLACK_STORAGE');
  assert.equal(result.path.unspecified_storage_length_count,1);
});

test('multiple U-turn and slack occurrences preserve sequence, quantities and invalid-dimension checks',()=>{
  const {segments,group,draft}=manualFixture(),c=segments.find(e=>e.id==='s-c').target;
  segments.push({id:'extra',segment_id:'extra',label:'Storage tray',tier:1,edge_type:'PASSAGE',source:c,target:{...c,node_id:'storage-end',y_in:15},planar_length_in:5});
  const engine=new ManualRouteEngine(segments),turn=requiredRouteSegment(engine,['extra']);
  const stops=[{...turn,id:'first',kind:'U_TURN',extraLength:'96'}, {...turn,id:'second',kind:'U_TURN'},
    {...requiredRouteSegment(engine,['s-c']),id:'third',kind:'SLACK_STORAGE',extraLength:'4 ft'}];
  const result=planSharedRoute(engine,group,draft,stops);
  assert.equal(result.draft.ids.filter(id=>id==='extra').length,4);
  assert.deepEqual(result.draft.maneuvers.map(m=>m.kind),['U_TURN','U_TURN','SLACK_STORAGE']);
  assert.equal(result.path.extra_stored_length_in,144);assert.equal(result.path.unspecified_storage_length_count,1);
  assert.throws(()=>planSharedRoute(engine,group,draft,[{...stops[0],position:'99 in'}]),/No loop-free route/);
  assert.throws(()=>planSharedRoute(engine,group,draft,[{...stops[0],extraLength:'-1'}]),/Enter integer inches/);
});

test("shared required segments produce complete independent routes for several rack pairs without requests",()=>{
  const oldFetch=globalThis.fetch;
  globalThis.fetch=()=>assert.fail('Shared route planning must stay local');
  try {
    const {segments,group,draft}=manualFixture(),engine=new ManualRouteEngine(segments);
    const groups=[group,{...group,uid:'second',source_cabinet_uid:'middle'},
      {...group,uid:'reverse',source_cabinet_uid:'destination',destination_cabinet_uid:'source'}];
    const required=[requiredRouteSegment(engine,['n-ne']),requiredRouteSegment(engine,['ne-end'])];
    const before=JSON.stringify({groups,draft,required,segments});
    const results=groups.map(g=>planSharedRoute(engine,g,draft,required));
    for(const [index,result] of results.entries()) {
      assert.equal(engine.isComplete(groups[index],result.draft),true);
      for(const item of required)assert.ok(item.segmentIds.some(id=>result.path.load_ids.includes(id)));
      assert.equal(new Set(result.path.points.map(p=>JSON.stringify([p.x_in,p.y_in,p.tier]))).size,result.path.points.length);
    }
    assert.deepEqual(results[0].draft.ids,['s-i','i-n','n-ne','ne-end']);
    assert.deepEqual(results[1].draft.ids,['i-n','n-ne','ne-end']);
    assert.deepEqual(results[2].draft.ids,['ne-end','n-ne','i-n','s-i']);
    assert.equal(results[2].reversed,true);
    assert.equal(JSON.stringify({groups,draft,required,segments}),before);
    assert.deepEqual(planSharedRoute(new ManualRouteEngine([...segments].reverse()),group,draft,required),results[0]);
  } finally {globalThis.fetch=oldFetch;}
});

test("shared segments respect selected tiers and need real openings at both approaches",()=>{
  const {segments,group,draft}=manualFixture();
  const upper=segments.map(e=>({...e,id:e.id+'-T2',tier:2,source:{...e.source,tier:2},target:{...e.target,tier:2}}));
  const hole=(point,id)=>({id,segment_id:id,label:id,edge_type:'VERTICAL',tier:null,source:point,target:{...point,tier:2},
    planar_length_in:0,vertical_transition_uid:id,lower_tier:1,upper_tier:2});
  let engine=new ManualRouteEngine([...segments,...upper]);
  const required={...requiredRouteSegment(engine,['n-ne','n-ne-T2']),tier:2};
  assert.throws(()=>planSharedRoute(engine,group,draft,[required]),/No loop-free route/);
  const north=segments.find(e=>e.id==='n-ne');
  const openings=[hole(north.source,'west-hole'),hole(north.target,'east-hole')];
  engine=new ManualRouteEngine([...segments,...upper,...openings]);
  const result=planSharedRoute(engine,group,draft,[required]);
  assert.ok(result.draft.ids.includes('n-ne-T2'));assert.ok(!result.draft.ids.includes('n-ne'));
  assert.equal(result.path.vertical_transition_count,2);
  assert.equal(result.path.planar_length_in,30);
  assert.equal(result.path.length_label,'Planar pathway length');
  assert.throws(()=>planSharedRoute(engine,group,draft,[{...required,tier:3}]),/unavailable on the chosen tier/);
});

test("unreachable and looping shared requirements fail without changing any saved route",()=>{
  const {segments,group,draft}=manualFixture();
  const engine=new ManualRouteEngine(segments);
  group.route=engine.preview(group,draft).suggestion;
  group.route_source='MANUAL';group.manual_version='keep-this';
  const before=JSON.stringify(group);
  assert.throws(()=>planSharedRoute(engine,group,draft,[requiredRouteSegment(engine,['n-tail'])]),/No loop-free route/);
  assert.throws(()=>requiredRouteSegment(engine,['unavailable']),/unavailable/);
  const required=requiredRouteSegment(engine,['n-ne']);
  assert.throws(()=>planSharedRoute(engine,group,draft,[required,required]),/once/);
  assert.throws(()=>planSharedRoute(engine,group,draft,Array(9).fill(required)),/at most 8/);
  assert.equal(JSON.stringify(group),before);
});

test("batch payload validation requires each group's own full chain and captured version",()=>{
  const {segments,group,draft}=manualFixture(),engine=new ManualRouteEngine(segments);
  const other={...group,uid:'second',source_cabinet_uid:'middle'};
  const required=[requiredRouteSegment(engine,['n-ne'])];
  const first=planSharedRoute(engine,group,draft,required).draft,second=planSharedRoute(engine,other,draft,required).draft;
  const versions={g:'prior-manual',second:null},drafts={g:first,second};
  const updates=validatedBatchGroups(engine,[group,other],drafts,versions);
  assert.deepEqual(updates.map(u=>[u.group_uid,u.expected_version]),[['g','prior-manual'],['second',null]]);
  assert.notDeepEqual(updates[0].segment_ids,updates[1].segment_ids);
  assert.throws(()=>validatedBatchGroups(engine,[group,other],{g:first},versions),/Complete every selected/);
  assert.throws(()=>validatedBatchGroups(engine,[group,other],{g:first,second:first},versions),/connected/);
  assert.throws(()=>validatedBatchGroups(engine,[group],drafts,{}),/version is missing/);
  assert.throws(()=>validatedBatchGroups(engine,[group,group],drafts,versions),/distinct/);
  assert.throws(()=>validatedBatchGroups(engine,Array.from({length:201},(_,i)=>({...group,uid:String(i)})),drafts,versions),/1–200/);
});

test("manual clicks, chain validation, and A* remainders work locally without requests", () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => {assert.fail('Incomplete route editing must not make network requests');};
  try {
    const {segments, group, draft} = manualFixture(), engine = new ManualRouteEngine(segments);
    const first = engine.preview(group, draft);
    assert.equal(first.complete, false);
    const north = first.next_chains.find(c => c.load_ids.includes('i-n'));
    assert.deepEqual(north.load_ids, ['s-i','i-n']);
    const prefix = {...draft,ids:north.load_ids};
    const next = engine.preview(group, prefix);
    assert.deepEqual(next.prefix.points.at(-1), next.suggestion.points[0]);
    assert.equal(engine.isComplete(group, prefix), false);
    const full = {...draft,ids:[...prefix.ids,...next.suggestion.load_ids]};
    assert.equal(engine.isComplete(group, full), true);
    assert.equal(engine.preview(group, full).suggestion, null);
    assert.deepEqual(engine.preview(group, full).next_chains, []);
    assert.throws(() => engine.preview(group, {...draft,ids:['n-ne']}), /connected/);
    assert.throws(() => engine.preview(group, {...draft,ids:['s-i','s-i']}), /loop|backtrack/);
    assert.throws(() => engine.preview(group, {...draft,ids:['disabled']}), /unavailable/);
    assert.deepEqual(engine.preview(group, draft).suggestion, new ManualRouteEngine([...segments].reverse()).preview(group, draft).suggestion);
  } finally {globalThis.fetch = previousFetch;}
});

test("disconnected segment clicks bridge locally, include the clicked edge, and preserve a single undo checkpoint", () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => {assert.fail('Segment bridging must stay local');};
  try {
    const {segments,group,draft} = manualFixture(), engine = new ManualRouteEngine(segments);
    const prefix = {...draft,ids:['s-i'],checkpoints:[0]}, before = structuredClone(prefix);
    const result = engine.connectSegment(group,prefix,'n-ne');
    assert.deepEqual(result.bridge.load_ids,['i-n']);
    assert.deepEqual(result.draft.ids,['s-i','i-n','n-ne']);
    assert.deepEqual(result.draft.checkpoints,[0,1]);
    assert.deepEqual(result.draft.ids.slice(0,result.draft.checkpoints.at(-1)),prefix.ids);
    assert.deepEqual(prefix,before);
    const preview = engine.preview(group,result.draft);
    assert.equal(preview.complete,false);
    assert.deepEqual(preview.suggestion.load_ids,['ne-end']);
    assert.equal(engine.isComplete(group,{...result.draft,ids:[...result.draft.ids,...preview.suggestion.load_ids]}),true);
    const reversed = new ManualRouteEngine([...segments].reverse().map(e=>e.id==='n-ne'?{...e,source:e.target,target:e.source}:e));
    assert.deepEqual(reversed.connectSegment(group,prefix,'n-ne').draft,result.draft);
    const connected = engine.connectSegment(group,{...draft,ids:['s-i','i-n']},'n-ne');
    assert.deepEqual(connected.bridge.load_ids,[]);
    assert.deepEqual(connected.draft.ids,['s-i','i-n','n-ne']);
  } finally {globalThis.fetch = previousFetch;}
});

test("segment bridging compares routed costs to both endpoints instead of straight-line proximity", () => {
  const p = (name,x,y,cabinet=null) => ({node_id:name,x_in:x,y_in:y,tier:1,cabinet_uid:cabinet});
  const s=p('s',0,0,'source'), a=p('a',10,0), b=p('b',10,20), c=p('c',0,20), u=p('u',-10,0), v=p('v',-10,30), w=p('w',10,30), z=p('z',30,0,'destination');
  const edge = (id,source,target) => ({id,segment_id:id,source,target,edge_type:'PASSAGE',planar_length_in:Math.abs(source.x_in-target.x_in)+Math.abs(source.y_in-target.y_in),label:id});
  const segments=[edge('s-u',s,u),edge('u-v',u,v),edge('v-w',v,w),edge('w-a',w,a),edge('s-c',s,c),edge('c-b',c,b),edge('clicked',a,b),edge('a-z',a,z)];
  const {group,draft}=manualFixture(), result=new ManualRouteEngine(segments).connectSegment(group,draft,'clicked');
  assert.deepEqual(result.bridge.load_ids,['s-c','c-b']);
  assert.equal(result.bridge.planar_length_in,30);
  assert.deepEqual(result.draft.ids,['s-c','c-b','clicked']);
  assert.equal(new ManualRouteEngine(segments).preview(group,result.draft).prefix.points.at(-1).node_id,'a');
});

test("segment bridging rejects unreachable, already-used and post-destination paths without changing the draft", () => {
  const {segments,group,draft}=manualFixture(), engine=new ManualRouteEngine(segments);
  const north={...draft,ids:['s-i','i-n']}, before=structuredClone(north);
  assert.throws(()=>engine.connectSegment(group,north,'s-i'),/Cannot connect/);
  assert.deepEqual(north,before);
  assert.throws(()=>engine.connectSegment(group,draft,'missing'),/unavailable/);
  // The only alternative approach would revisit the source or pass the final destination.
  assert.throws(()=>engine.connectSegment(group,{...draft,ids:['s-c']},'n-ne'),/Cannot connect/);
  const full={...draft,ids:['s-i','i-n','n-ne','ne-end']};
  assert.throws(()=>engine.connectSegment(group,full,'c-ce'),/complete/);
  const remote={...segments[0],id:'island',source:{...segments[0].source,x_in:100},target:{...segments[0].target,x_in:100}};
  assert.throws(()=>new ManualRouteEngine([...segments,remote]).connectSegment(group,draft,'island'),/Cannot connect/);
});

test("bridging to another tier requires its physical opening and never invents vertical distance", () => {
  const {segments,group,draft}=manualFixture();
  const layered=[...segments,...segments.map(e=>({...e,id:`${e.id}-T2`,tier:2,source:{...e.source,tier:2},target:{...e.target,tier:2}}))];
  assert.throws(()=>new ManualRouteEngine(layered).connectSegment(group,{...draft,endTier:2},'n-ne-T2'),/Cannot connect/);
  const n=segments.find(e=>e.id==='n-ne').source;
  layered.push({id:'hole',segment_id:'hole',label:'N opening',edge_type:'VERTICAL',source:n,target:{...n,tier:2},planar_length_in:0,vertical_transition_uid:'vt-1-2'});
  const engine=new ManualRouteEngine(layered), result=engine.connectSegment(group,{...draft,endTier:2},'n-ne-T2');
  assert.deepEqual(result.bridge.load_ids,['s-i','i-n','hole']);
  assert.equal(result.bridge.vertical_transition_count,1);
  assert.equal(result.bridge.planar_length_in,5);
  assert.equal(engine.preview(group,result.draft).prefix.planar_length_in,25);
});

test("local tier-aware A* needs separate adjacent-tier physical openings and adds no vertical length", () => {
  const {segments,group,draft} = manualFixture();
  const layered = [...segments];
  for (const tier of [2,3]) layered.push(...segments.map(e => ({...e,id:`${e.id}-T${tier}`,tier,source:{...e.source,tier},target:{...e.target,tier}})));
  let engine = new ManualRouteEngine(layered);
  assert.equal(engine.preview(group,{...draft,endTier:2}).suggestion,null);
  const north = segments.find(e=>e.id==='n-ne').source;
  const hole = (lower,upper) => ({id:`hole-${lower}-${upper}`,segment_id:'opening',label:'Physical opening',edge_type:'VERTICAL',tier:null,source:{...north,tier:lower},target:{...north,tier:upper},planar_length_in:0,vertical_transition_uid:`vt-${lower}-${upper}`});
  layered.push(hole(1,2)); engine = new ManualRouteEngine(layered);
  assert.equal(engine.preview(group,{...draft,endTier:2}).suggestion.vertical_transition_count,1);
  assert.equal(engine.preview(group,{...draft,endTier:3}).suggestion,null);
  layered.push(hole(2,3)); engine = new ManualRouteEngine(layered);
  const result=engine.preview(group,{...draft,endTier:3}).suggestion;
  assert.equal(result.vertical_transition_count,2);
  assert.equal(result.planar_length_in,30);
  assert.equal(engine.preview(group,draft).suggestion.vertical_transition_count,0);
  assert.throws(()=>new ManualRouteEngine([...segments,hole(1,3)]),/Invalid tier opening/);
  assert.throws(()=>new ManualRouteEngine([{...segments[0],target:{...segments[0].target,tier:2}}]),/requires a physical opening/);
});

test("route cable table loads real detail fields and strictly filters membership and type", async () => {
  const member = (uid, reverse = false) => ({uid, source_cabinet_uid: reverse ? "cab-b" : "cab-a", destination_cabinet_uid: reverse ? "cab-a" : "cab-b"});
  const selected = {uid: "member-1", cable_type: "LC", progress: {pulled: "complete"}, status: "Cable Is Ran: Complete", length_used_meters: 12, group: "Actual group", a_port_uid: "actual-a", z_port_uid: "actual-z"};
  const request = {source: "801", target: "811", cableType: "LC", inventoryCables: [member("member-1"), member("changed-type", true)]};
  const calls = [];
  const response = await loadRoutingCableTable(request, async (a, z) => {
    calls.push([a, z]);
    return {cables: [selected, {...selected, uid: "not-on-segment"}, {...selected, uid: "changed-type", cable_type: "MPO"}]};
  });
  assert.deepEqual(calls, [["cab-a", "cab-b"]]);
  assert.deepEqual(response.cables, [selected]);
  assert.equal(response.source_cabinet_uid, "801");
  assert.equal(response.target_cabinet_uid, "811");
});

test("route cable tables do not truncate large groups and propagate load errors", async () => {
  const inventoryCables = Array.from({length: 288}, (_, n) => ({uid: `mpo-${n}`, source_cabinet_uid: "a", destination_cabinet_uid: "z"}));
  const request = {source: "801", target: "810", cableType: "MPO", inventoryCables};
  const response = await loadRoutingCableTable(request, async () => ({cables: inventoryCables.map(c => ({uid: c.uid, cable_type: "MPO"}))}));
  assert.equal(response.cables.length, 288);
  await assert.rejects(loadRoutingCableTable(request, async () => {throw new Error("API unavailable");}), /API unavailable/);
  await assert.rejects(loadRoutingCableTable({...request, inventoryCables: [{uid: "missing-cabinet"}]}, async () => {assert.fail("No invented cabinet lookup");}), /Cabinet references are missing/);
});


test("formats integer inches without feet rounding", () => {
  for (const [value, text] of [[24, `2'-0"`], [34, `2'-10"`], [96, `8'-0"`], [120, `10'-0"`], [264, `22'-0"`], [336, `28'-0"`], [360, `30'-0"`], [788, `65'-8"`]]) {
    assert.equal(formatInches(value), text);
    assert.equal(parseInches(text), value);
  }
});
test("parses field feet/inches input", () => {
  for (const text of [`2'-10"`, `2' 10"`, "2ft 10in", "2′10″", "34", "34 in"]) assert.equal(parseInches(text), 34);
  assert.equal(parseInches("22ft"), 264);
  assert.equal(parseInches("0"), 0);
});
test("rejects invalid and fractional dimensions", () => {
  for (const text of ["", "-1", "2.5ft", `2'-12"`, "abc", "1.5", "2 10"]) assert.throws(() => parseInches(text));
  assert.throws(() => formatInches(34.5));
});

function inventoryFixture() {
  const cabinets = [
    { cabinet_uid: "a1", cabinet_id: "001", source_col: 7 },
    { cabinet_uid: "a2", cabinet_id: "002", source_col: 8 },
    { cabinet_uid: "a10", cabinet_id: "010", source_col: 16 },
    { cabinet_uid: "b11", cabinet_id: "011", source_col: 16 },
    { cabinet_uid: "b20", cabinet_id: "020", source_col: 7 },
  ];
  return { layout: { cabinets_per_row: 10 }, cabinets, geometry: {
    bands: [{ uid: "south", start_in: 394, end_in: 754, width_in: 360 }],
    cabinet_rows: [
      { uid: "a", row_field_band_uid: "south", start_in: 120, end_in: 144, cabinet_number_start: 1, cabinet_number_end: 10, existing_cabinet_uids: ["a1", "a2", "a10"] },
      { uid: "b", row_field_band_uid: "south", start_in: 240, end_in: 264, cabinet_number_start: 11, cabinet_number_end: 20, existing_cabinet_uids: ["b11", "b20"] },
    ],
  } };
}
test("cabinet tiles preserve imported serpentine ordering and cabinet-row bounds", () => {
  const tiles = placeRoutingCabinets(inventoryFixture());
  const byId = new Map(tiles.map(t => [t.cabinet.cabinet_id, t]));
  assert.equal(tiles.length, 5);
  assert.equal(byId.get("001").y, 718); // leftmost when the map is rotated to match the cabinet map
  assert.equal(byId.get("010").y, 394);
  assert.equal(byId.get("020").y, 718);
  assert.equal(byId.get("011").y, 394);
  assert.ok(tiles.every(t => t.width === 24 && t.height === 36));
  assert.equal(byId.get("001").x, 120);
  assert.equal(byId.get("011").x, 240);
});
test("missing cabinets retain their empty display slots", () => {
  const data = inventoryFixture();
  data.cabinets = data.cabinets.filter(c => c.cabinet_id !== "002");
  const tiles = placeRoutingCabinets(data);
  assert.equal(tiles.length, 4);
  assert.equal(tiles.find(t => t.cabinet.cabinet_id === "010").y, 394);
  assert.ok(!tiles.some(t => t.rowUid === "a" && t.y === 682));
});
test("FDP tiles retain their identity and leave a numbered N/A tile in the original slot", () => {
  const data = inventoryFixture();
  const fdp = data.cabinets.find(c => c.cabinet_uid === "a2");
  const anchor = data.cabinets.find(c => c.cabinet_uid === "a10");
  Object.assign(fdp, { rack_tag: "FDP-C2", fdp_nearest_rack_id: "010", source_row: 1 });
  Object.assign(anchor, { category: "N/A", source_row: 1 });
  const tiles = placeRoutingCabinets(data);
  assert.equal(tiles.find(t => t.cabinet.cabinet_uid === "a2").slot, 9);
  assert.equal(tiles.find(t => t.cabinet.cabinet_uid === "a2").cabinet.cabinet_id, "002");
  const vacated = tiles.find(t => t.vacatedRackId === "002");
  assert.equal(vacated.slot, 1);
  assert.equal(vacated.cabinet, anchor);
  assert.equal(vacated.cabinet.category, "N/A");
  assert.equal(fdp.source_col, 8);
  assert.equal(anchor.source_col, 16);
  assert.equal(tiles.length, 5);
});
test("unmapped and ambiguous inventory does not create invented cabinet tiles", () => {
  const data = inventoryFixture();
  data.cabinets.forEach(c => c.source_col = null);
  assert.deepEqual(placeRoutingCabinets(data), []);
  data.cabinets = [];
  assert.deepEqual(placeRoutingCabinets(data), []);
});

function conceptualFixture() {
  const data = inventoryFixture();
  data.layout.cabinet_row_depth_in = 24;
  data.geometry.bands = [
    { uid: "north-passage", ordinal: 0, kind: "PASSAGE", code: "NORTH", start_in: 0, end_in: 34, width_in: 34 },
    { uid: "north", ordinal: 1, kind: "ROW_FIELD", start_in: 34, end_in: 370, width_in: 336 },
    { uid: "central", ordinal: 2, kind: "PASSAGE", code: "CENTRAL", start_in: 370, end_in: 394, width_in: 24 },
    { uid: "south", ordinal: 3, kind: "ROW_FIELD", start_in: 394, end_in: 754, width_in: 360 },
    { uid: "south-passage", ordinal: 4, kind: "PASSAGE", code: "SOUTH", start_in: 754, end_in: 788, width_in: 34 },
  ];
  data.geometry.sections = Array.from({ length: 5 }, (_, i) => ({ uid: `s${i + 1}`, ordinal: i + 1, name: `Section ${i + 1}`, start_in: i * 480, end_in: i * 480 + 264 }));
  data.geometry.row_pairs = data.geometry.sections.map(s => ({ uid: `pair-${s.uid}`, routing_section_uid: s.uid, row_field_band_uid: "south", start_in: s.start_in, end_in: s.end_in, hot_aisle_start_in: s.start_in + 144, hot_aisle_end_in: s.start_in + 240 }));
  data.geometry.cabinet_rows.forEach((row, i) => Object.assign(row, { row_pair_uid: "pair-s1", position_in_pair: i ? "B" : "A", name: i ? "Rack 11-20" : "Rack 1-10", enabled: true }));
  data.geometry.gaps = data.geometry.sections.slice(0, 4).map(s => ({ after_section_uid: s.uid, start_in: s.end_in, end_in: s.end_in + 216, center_in: s.end_in + 108 }));
  data.geometry.hall_length_in = 2304;
  return data;
}
const conceptual = data => conceptualLayout(data, placeRoutingCabinets(data));
test("conceptual map keeps five sections, four gaps, cabinet ordering and continuous passages", () => {
  const data = conceptualFixture(), view = conceptual(data);
  assert.equal(view.sections.length, 5);
  assert.equal(view.gaps.length, 4);
  assert.deepEqual(view.passages.map(p => p.code), ["SOUTH", "CENTRAL", "NORTH"]);
  assert.equal(view.cabinets.length, 5);
  assert.ok(view.cabinets.find(c => c.cabinet.cabinet_id === "001").x < view.cabinets.find(c => c.cabinet.cabinet_id === "010").x);
  assert.ok(view.cabinets.find(c => c.cabinet.cabinet_id === "020").x < view.cabinets.find(c => c.cabinet.cabinet_id === "011").x);
  const stations = data.geometry.gaps.map(g => g.center_in);
  for (let i = 1; i < stations.length; i++) assert.ok(view.stationY(stations[i]) > view.stationY(stations[i - 1]));
  assert.equal(view.projectNode({ passage_band_uid: "central", station_in: stations[2] }).x, view.passages[1].x);
});
test("conceptual spacing is independent of physical dimensions and does not mutate model data", () => {
  const data = conceptualFixture(), before = structuredClone(data), first = conceptual(data);
  assert.deepEqual(data, before);
  const scaled = structuredClone(data);
  scaled.layout.cabinet_row_depth_in *= 2;
  for (const group of [scaled.geometry.bands, scaled.geometry.sections, scaled.geometry.row_pairs, scaled.geometry.cabinet_rows, scaled.geometry.gaps]) {
    for (const record of group) for (const key of Object.keys(record)) if (key.endsWith("_in") && typeof record[key] === "number") record[key] *= 2;
  }
  scaled.geometry.hall_length_in *= 2;
  const second = conceptual(scaled);
  assert.deepEqual(first.passages, second.passages);
  assert.deepEqual(first.sections, second.sections);
  assert.deepEqual(first.gaps, second.gaps);
  assert.deepEqual(first.cabinets, second.cabinets);
  assert.equal(first.stationY(372), second.stationY(744));
  assert.equal(data.geometry.bands[0].width_in, 34);
});
test("conceptual station projection preserves the same tier station and all empty section gaps", () => {
  const data = conceptualFixture();
  data.geometry.row_pairs = [];
  data.geometry.cabinet_rows = [];
  data.cabinets = [];
  data.geometry.sections.forEach((section, i) => { section.start_in = i * 216; section.end_in = i * 216; });
  data.geometry.gaps.forEach((gap, i) => { gap.start_in = i * 216; gap.end_in = (i + 1) * 216; gap.center_in = i * 216 + 108; });
  data.geometry.hall_length_in = 864;
  const view = conceptual(data);
  assert.equal(view.sections.length, 5);
  assert.equal(view.gaps.length, 4);
  assert.deepEqual(view.projectNode({ passage_band_uid: "central", station_in: 600, tier: 1 }), view.projectNode({ passage_band_uid: "central", station_in: 600, tier: 2 }));
  assert.ok(view.height > 0);
});

function segmentFixture() {
  const data = conceptualFixture();
  data.geometry.bands.forEach(b => b.center_in = (b.start_in + b.end_in) / 2);
  data.geometry.bands[1].code = "NORTH_FIELD";
  data.geometry.bands[3].code = "SOUTH_FIELD";
  data.bands = data.geometry.bands;
  data.vertical_transitions = [];
  data.segment_annotations = [];
  data.cabinet_rows = data.geometry.cabinet_rows;
  data.geometry.cross_routes = data.geometry.cabinet_rows.map((r, i) => ({ uid: `cold${i}`, kind: "CABINET_COLD_AISLE", cabinet_row_uid: r.uid,
    station_in: i ? 276 : 108, width_in: 24, effective_enabled: true }));
  data.geometry.cross_routes.push({ uid: "gap1", kind: "SECTION_GAP", section_boundary_after_section_uid: "s1", label: "Section 1-2 gap route", station_in: 372, width_in: 24, effective_enabled: true });
  return data;
}
test("conceptual spans retain physical lengths/widths and select their cabinet field without duplicate continuations", () => {
  const data = segmentFixture();
  const segments = conceptualSegments(data);
  const cold = segments.filter(s => s.cross_route_uid === "cold0");
  assert.equal(cold.length, 1);
  assert.equal(cold[0].from_passage_band_uid, "central");
  assert.equal(cold[0].planar_length_in, 389);
  assert.equal(cold[0].width_in, 24);
  assert.deepEqual(segments.filter(s => s.cross_route_uid === "gap1").map(s => s.planar_length_in), [365, 389]);
  for (const passage of data.bands.filter(b => b.kind === "PASSAGE")) {
    assert.equal(segments.filter(s => s.passage_band_uid === passage.uid).reduce((sum, s) => sum + s.planar_length_in, 0), data.geometry.hall_length_in);
  }
  data.geometry.cross_routes[0].effective_enabled = false;
  assert.ok(!conceptualSegments(data).some(s => s.cross_route_uid === "cold0"));
});
test("manual interval endpoints split guides and markings match only their tier and covered span", () => {
  const data = segmentFixture();
  const marking = { uid: "manual", passage_band_uid: "central", start_station_in: 50, end_station_in: 150, tier: 1, usable: false, cable_classes: [] };
  data.segment_annotations = [marking];
  const segments = conceptualSegments(data).filter(s => s.passage_band_uid === "central");
  assert.ok(segments.some(s => s.start_station_in === 50));
  assert.ok(segments.some(s => s.end_station_in === 150));
  const covered = segments.find(s => s.start_station_in === 50);
  assert.equal(annotationFor(data, covered, 1), marking);
  assert.equal(annotationFor(data, covered, 2), undefined);
  assert.equal(annotationFor(data, covered, null), undefined);
  assert.equal(annotationFor(data, segments.find(s => s.start_station_in === 150), 1), undefined);
});
test("conceptual view retains original cabinet dimensions, adds spacing, and uses a narrower hot gap", () => {
  const data = conceptualFixture();
  const view = conceptualLayout(data, placeRoutingCabinets(data), { cellWidth: 46, cellHeight: 30, hotAisleGap: 10 });
  assert.ok(view.cabinets.every(t => t.width === 46 && t.height === 30));
  const first = view.cabinets.find(t => t.cabinet.cabinet_id === "001"), next = view.cabinets.find(t => t.cabinet.cabinet_id === "002");
  assert.ok(next.x - first.x > first.width);
  assert.equal(view.hotAisles[0].height, 10);
  assert.ok(view.rows.get("b").y - view.rows.get("a").y - first.height < 56);
});

function cabinetRunFixture() {
  const data = segmentFixture();
  data.geometry.sections.forEach((section, i) => Object.assign(section, { start_in: i ? 528 + i * 216 : 0, end_in: i ? 528 + i * 216 : 528, data_hall_id: `DH1-${i + 1}` }));
  data.geometry.gaps = data.geometry.sections.slice(0, 4).map(s => ({ after_section_uid: s.uid, start_in: s.end_in, end_in: s.end_in + 216, center_in: s.end_in + 108 }));
  data.geometry.hall_length_in = 1512;
  data.geometry.row_pairs = [data.geometry.row_pairs[0], { uid: "pair-s1-2", routing_section_uid: "s1", row_field_band_uid: "south", start_in: 264, end_in: 528, hot_aisle_start_in: 408, hot_aisle_end_in: 504 }];
  data.geometry.cabinet_rows.forEach(r => r.section_uid = "s1");
  data.cabinets.push(...[
    { cabinet_uid: "c021", cabinet_id: "021", source_col: 7 }, { cabinet_uid: "c030", cabinet_id: "030", source_col: 16 },
    { cabinet_uid: "c031", cabinet_id: "031", source_col: 16 }, { cabinet_uid: "c040", cabinet_id: "040", source_col: 7 },
  ].map(c => ({ ...c, data_hall_id: "DH1-1" })));
  for (const [uid, position, first, start, cabinets] of [["row21", "A", 21, 384, ["c021", "c030"]], ["row31", "B", 31, 504, ["c031", "c040"]]]) {
    data.geometry.cabinet_rows.push({ uid, row_pair_uid: "pair-s1-2", row_field_band_uid: "south", section_uid: "s1", position_in_pair: position,
      cabinet_number_start: first, cabinet_number_end: first + 9, start_in: start, end_in: start + 24, center_in: start + 12,
      existing_cabinet_uids: cabinets, enabled: true, name: `Rack ${first}-${first + 9}` });
    data.geometry.cross_routes.push({ uid: `route-${uid}`, kind: "CABINET_COLD_AISLE", cabinet_row_uid: uid, station_in: position === "A" ? 372 : 540,
      station_source: "DERIVED", width_in: 24, effective_enabled: true });
  }
  data.cabinet_rows = data.geometry.cabinet_rows;
  return data;
}

function tierFixture() {
  const data = cabinetRunFixture();
  data.cross_route_tiers = [];
  data.passage_tiers = [];
  data.bundle_placements = [];
  data.geometry.cabinet_rows.forEach((r, i) => { r.row_number = i + 1; r.display_name = `Row ${i + 1}`; });
  data.geometry.cross_routes.forEach(r => { if (r.cabinet_row_uid) r.display_label = rowName(data, r.cabinet_row_uid); });
  data.geometry.station_labels = data.bands.filter(b => b.kind === "PASSAGE").flatMap(b => [[108, "R1"], [276, "R2"], [372, "R3"], [540, "R4"]].map(([station, token]) => ({ passage_band_uid: b.uid, station_in: station, token })));
  return data;
}
test("row and passage labels use backend row numbers and station tokens", () => {
  const data = tierFixture();
  assert.equal(rowName(data, "row21"), "Row 3");
  assert.equal(passageName(data, "south-passage", 108, 276), "South R1–2");
  assert.equal(passageName(data, "central", 108, 276), "Central R1–2");
  assert.equal(passageName(data, "north-passage", 108, 372), "North R1–3");
  assert.equal(conceptualSegments(data).find(s => s.cross_route_uid === "route-row21").label, "Row 3");
});
test("saved sectional positions and AFF elevations filter openings to the selected span", () => {
  const data = tierFixture(), segments = conceptualSegments(data), selected = segments.find(s => s.passage_band_uid === "central" && s.start_station_in === 372);
  data.passage_tiers = [1, 2, 3].map(tier => ({ uid: `t${tier}`, passage_band_uid: "central", tier, enabled: true, pathway_type: "LADDER_RACK", elevation_in: 96 + tier * 24 }));
  data.segment_annotations = [{ uid: "section", passage_band_uid: "central", start_station_in: 372, end_station_in: 540, tier: null, section_reference: "Inner toward NORTH_FIELD; viewing +X", cable_classes: [], usable: true }];
  data.bundle_placements = [{ uid: "bundle", segment_annotation_uid: "section", tier: 2, layer: 2, position: 3, enabled: true, cable_class: "LC", resolved_label: "LC group A", source_available: true }];
  data.vertical_transitions = [
    { uid: "hole12", passage_band_uid: "central", station_in: 372, lower_tier: 1, upper_tier: 2, enabled: true },
    { uid: "hole23", passage_band_uid: "central", station_in: 372, lower_tier: 2, upper_tier: 3, enabled: true },
    { uid: "outside", passage_band_uid: "central", station_in: 541, lower_tier: 1, upper_tier: 2, enabled: true },
    { uid: "other", passage_band_uid: "south-passage", station_in: 400, lower_tier: 1, upper_tier: 2, enabled: true },
  ];
  const model = segmentTierModel(data, selected);
  assert.deepEqual(model.openings.map(o => o.uid), ["hole12", "hole23"]);
  assert.deepEqual(model.records.map(t => t.elevation_in), [120, 144, 168]);
  assert.deepEqual([model.blocks[0].tier, model.blocks[0].layer, model.blocks[0].position], [2, 2, 3]);
});
test("cross-route sections show only openings at their passage junctions and keep disabled records distinct", () => {
  const data = tierFixture(), selected = conceptualSegments(data).find(s => s.cross_route_uid === "route-row21");
  data.vertical_transitions = [
    { uid: "central", passage_band_uid: "central", station_in: 372, lower_tier: 1, upper_tier: 2, enabled: true },
    { uid: "south", passage_band_uid: "south-passage", station_in: 372, lower_tier: 2, upper_tier: 3, enabled: false },
    { uid: "north", passage_band_uid: "north-passage", station_in: 372, lower_tier: 1, upper_tier: 2, enabled: true },
  ];
  const model = segmentTierModel(data, selected);
  assert.deepEqual(model.openings.map(o => o.uid), ["central", "south"]);
  assert.deepEqual(model.tiers, []);
  assert.deepEqual(model.blocks, []);
});

test("tier markings show cable types without inventing sectional bundle positions", () => {
  const data = tierFixture(), selected = conceptualSegments(data).find(s => s.passage_band_uid === "central" && s.start_station_in === 372);
  data.passage_tiers = [1, 2].map(tier => ({ uid: `t${tier}`, passage_band_uid: "central", tier, enabled: true, pathway_type: "LADDER_RACK", elevation_in: null }));
  data.segment_annotations = [{ uid: "types", passage_band_uid: "central", start_station_in: 372, end_station_in: 540, tier: 1, cable_classes: ["LC", "MPO"], usable: true }];
  const model = segmentTierModel(data, selected);
  assert.deepEqual(model.markedClasses[1], ["LC", "MPO"]);
  assert.deepEqual(model.markedClasses[2], []);
  assert.deepEqual(model.blocks, []);
});

test("metric display converts integer inches exactly and feet/inches remain canonical inches", () => {
  assert.equal(formatMillimeters(1), "25.4 mm");
  assert.equal(formatMillimeters(parseInches(`1'-0"`)), "304.8 mm");
  assert.equal(formatMillimeters(10), "254 mm");
  assert.throws(() => formatMillimeters(1.5));
});

test("physical-only rectangles do not manufacture grid slots or modify physical dimensions", () => {
  const data = tierFixture(), segment = conceptualSegments(data).find(s => s.cross_route_uid === "route-row21");
  data.segment_annotations = [{...segment, uid:"annotation", tier:null}];
  data.bundle_placements = [{uid:"rect",segment_annotation_uid:"annotation",tier:1,enabled:true,source_available:true,layer:null,position:null,slot_width:null,slot_height:null,offset_across_in:2,offset_up_in:1,occupied_width_in:6,occupied_height_in:3}];
  const before = structuredClone(data), model = segmentTierModel(data,segment);
  assert.equal(model.blocks.length,1);
  assert.deepEqual([model.blocks[0].layer,model.blocks[0].position,model.blocks[0].slot_width,model.blocks[0].slot_height],[null,null,null,null]);
  assert.deepEqual([model.blocks[0].offset_across_in,model.blocks[0].offset_up_in,model.blocks[0].occupied_width_in,model.blocks[0].occupied_height_in],[2,1,6,3]);
  assert.deepEqual(data,before);
});


test("inner faces cabinets/hot aisle; CENTRAL never receives inner/outer labels", () => {
  const data = tierFixture(); data.layout.longitudinal_direction = "EAST";
  const segments = conceptualSegments(data);
  const a = segments.find(s => s.cross_route_uid === "route-row21");
  const b = segments.find(s => s.cross_route_uid === "route-row31");
  assert.equal(sectionDirections(data, a).inner, "EAST");
  assert.equal(sectionDirections(data, b).inner, "WEST");
  const north = {passage_band_uid: "north-passage"}, south = {passage_band_uid: "south-passage"};
  assert.equal(sectionDirections(data, north).inner, "SOUTH");
  assert.equal(sectionDirections(data, south).inner, "NORTH");
  const central = sectionDirections(data, {passage_band_uid: "central"});
  assert.equal(central.inner, null); assert.equal(central.hasInner, false);
  assert.deepEqual([sectionView(central, "SOUTH", false).left, sectionView(central, "SOUTH", false).right], ["North", "South"]);
});

test("reversing a section swaps cardinal sides and viewing direction without changing occupations", () => {
  const data = tierFixture(); data.layout.longitudinal_direction = "EAST";
  const segments = conceptualSegments(data);
  const model = segmentTierModel(data, segments.find(s => s.cross_route_uid === "route-row21")), before = structuredClone(model);
  const a = sectionView(model.directions, null, false), b = sectionView(model.directions, null, true);
  assert.equal(a.left, b.right); assert.equal(a.right, b.left);
  assert.equal(a.from, b.to); assert.equal(a.to, b.from);
  assert.deepEqual(model, before);
});

test("real cable membership deduplicates overlapping placements and filters by reference, not cable type", () => {
  const a = {uid: "actual-1", cable_type: "LC"}, b = {uid: "actual-2", cable_type: "LC"};
  const {cables, members} = collectPlacementCables([{placement_uid: "group-a", cables: [a]}, {placement_uid: "group-b", cables: [a, b]}]);
  assert.deepEqual(cables.map(c => c.uid), ["actual-1", "actual-2"]);
  const visible = cables.map(c => ({...c, id: c.uid}));
  assert.deepEqual(filterCableMembers(visible, "group-a", members).map(c => c.id), ["actual-1"]);
  assert.deepEqual(filterCableMembers(visible, "manual-label", members), []);
  assert.equal(filterCableMembers(visible, null, members).length, 2);
});

test("actual review projection uses cabinet tile centers and cold faces without changing inches", () => {
  const data = conceptualFixture(), view = conceptualLayout(data, placeRoutingCabinets(data));
  const before = structuredClone(data), tile = view.cabinets.find(c => c.cabinet.cabinet_uid === 'a1');
  const point = {cabinet_uid: 'a1', passage_band_uid: null, x_in: 108, y_in: 736};
  assert.equal(projectReviewPoint(data, view, point).x, tile.x + (tile.width - 2) / 2);
  const connector = reviewConnector(data, view, 'a1', point);
  assert.equal(connector.a.y, tile.y);
  assert.equal(connector.a.x, connector.b.x);
  assert.equal(projectReviewPoint(data, view, {...point, cabinet_uid: null, passage_band_uid: 'central'}).x, view.passageX.get('central'));
  assert.equal(projectReviewPoint(data, view, {...point, cabinet_uid: null, passage_band_uid: null, y_in: -1}), null);
  assert.deepEqual(data, before);
});

test("actual review filters precise used subsegments and preserves real member references", () => {
  const a = {uid: 'a', source_cabinet_uid: 'c1', destination_cabinet_uid: 'c2', cable_uids: ['real1'], route: {segment_ids: ['s1', 's2']}};
  const b = {uid: 'b', source_cabinet_uid: 'c2', destination_cabinet_uid: 'c3', cable_uids: ['real2'], route: {segment_ids: ['s1']}};
  const review = {groups: [a,b], loads: [{id: 'partial-s1', segment_id: 's1', group_uids: ['a']}]};
  assert.deepEqual(reviewGroupsForPart(review, 's1', 'partial-s1', null), [a]);
  assert.deepEqual(reviewGroupsForPart(review, 's1', null, null), [a,b]);
  assert.deepEqual(reviewGroupsForPart(review, null, null, 'c3'), [b]);
  assert.deepEqual(reviewGroupsForPart(review, null, null, null), [a,b]);
});

test("pathway focus includes whole groups and lets explicit cable, pair and cabinet focus narrow it", () => {
  const groups = [
    {uid:'a',source_cabinet_uid:'1',destination_cabinet_uid:'2'},
    {uid:'b',source_cabinet_uid:'3',destination_cabinet_uid:'4'},
    {uid:'c',source_cabinet_uid:'1',destination_cabinet_uid:'5'},
  ];
  const selected = new Set(['a','b']);
  assert.deepEqual(focusedRouteGroups(groups,null,null,undefined,selected),groups.slice(0,2));
  assert.deepEqual(focusedRouteGroups(groups,null,null,undefined,new Set()),[]);
  assert.deepEqual(focusedRouteGroups(groups,null,null,undefined,null),[]);
  assert.deepEqual(focusedRouteGroups(groups,'b',reviewPairKey(groups[0]),new Set(['1']),selected),[groups[1]]);
  assert.deepEqual(focusedRouteGroups(groups,null,reviewPairKey(groups[0]),new Set(['1']),selected),[groups[0]]);
  assert.deepEqual(focusedRouteGroups(groups,null,null,new Set(['1']),selected),[groups[0],groups[2]]);
});

test("physical segment and junction scope selects groups across tiers without truncating their routes", () => {
  const p=(x,tier)=>({x_in:x,y_in:382,tier});
  const route=(segments,points)=>({segment_ids:segments,points});
  const groups=[
    {uid:'a',route:route(['lead','selected','tail'],[p(0,1),p(120,1),p(240,1)])},
    {uid:'b',route:route(['selected','remote'],[p(120,3),p(360,3)])},
    {uid:'c',route:route(['other'],[p(480,1),p(600,1)])},
    {uid:'unrouted',route:null},
  ];
  const review={groups,loads:[]}, before=structuredClone(review);
  for(const selected of [reviewGroupsForPart(review,'selected',null,null),reviewGroupsForPart(review,null,null,null,p(120,2))]) {
    assert.deepEqual(selected.map(g=>g.uid),['a','b']);
    assert.equal(selected[0],groups[0]);
    assert.deepEqual(selected[0].route.segment_ids,['lead','selected','tail']);
  }
  assert.deepEqual(reviewGroupsForPart(review,'empty',null,null),[]);
  assert.deepEqual(review,before);
});

function cachedReviewFixture(){
  const p=x=>({node_id:`p${x}`,x_in:x,y_in:382,tier:2,passage_band_uid:'central',cabinet_uid:null});
  const edge={id:'edge',segment_id:'physical',source:p(0),target:p(120),tier:2,edge_type:'PASSAGE',planar_length_in:120};
  return {scope:'hall',topology_revision:'topology',inventory_cable_count:4,routed_cable_count:4,unrouted_cable_count:0,same_cabinet_count:0,cables:[{uid:'actual-cable',source_port_uid:'port'}],planning_segments:[edge],
    groups:[{uid:'bundle',count:4,cable_type:'LC',cable_class:'LC',cable_uids:['actual-cable'],manual_version:'version',route_source:'MANUAL',
      route:{method:'MANUAL',points:[p(0),p(120)],load_ids:['edge'],segment_ids:['physical'],planar_length_in:120,vertical_transition_count:0,length_label:'Planar pathway length'}}],
    loads:[{...edge,group_uids:['bundle'],cable_classes:['LC'],cable_count:4}]};
}

test("cached overview keeps bundle references, counts, tiers and manual routes but excludes individual cables",()=>{
  const review=cachedReviewFixture(),before=structuredClone(review),encoded=encodeReviewSummary(review);
  assert.deepEqual(encoded.cables,[]);assert.deepEqual(encoded.groups[0].cable_uids,[]);
  assert.doesNotMatch(JSON.stringify(encoded),/actual-cable|source_port_uid/);
  const restored=decodeCableReview(encoded);
  assert.equal(restored.groups[0].count,4);assert.equal(restored.groups[0].manual_version,'version');
  assert.deepEqual(restored.groups[0].route,review.groups[0].route);
  assert.deepEqual(restored.loads[0].group_uids,['bundle']);assert.deepEqual(review,before);
});

test("summary cache rejects expired, cross-layout, changed-geometry, corrupt-version and future entries",()=>{
  const now=1_000_000_000,entry={key:'layout',signature:'geometry',version:1,savedAt:now-100,summary:encodeReviewSummary(cachedReviewFixture())};
  assert.equal(validSummary(entry,'layout','geometry',now),true);
  for(const [value,key,signature] of [[undefined,'layout','geometry'],[entry,'other','geometry'],[entry,'layout','changed'],
    [{...entry,version:2},'layout','geometry'],[{...entry,summary:{...entry.summary,groups:null}},'layout','geometry'],[{...entry,savedAt:now+1},'layout','geometry'],
    [{...entry,savedAt:now-SUMMARY_MAX_AGE_MS},'layout','geometry']])assert.equal(validSummary(value,key,signature,now),false);
});

test("layout signature includes pathways, tiers, occupation and cabinet ordering",async()=>{
  const data={layout:{uid:'layout'},bands:[{width_in:34}],passage_tiers:[{tier:1,enabled:true}],cabinets:[{source_col:0}],bundle_placements:[{slot_width:3}]};
  const first=await layoutSignature(data);
  assert.equal(await layoutSignature(structuredClone(data)),first);
  for(const change of [v=>v.bands[0].width_in++,v=>v.passage_tiers[0].enabled=false,v=>v.cabinets[0].source_col++,v=>v.bundle_placements[0].slot_width++]){
    const changed=structuredClone(data);change(changed);assert.notEqual(await layoutSignature(changed),first);
  }
});

test("late disk results and cancelled loads cannot replace authoritative current summaries",()=>{
  const gate=new SummaryLoadGate();assert.equal(gate.acceptSaved(),true);assert.equal(gate.acceptCurrent(),true);assert.equal(gate.acceptSaved(),false);
  const cancelled=new SummaryLoadGate();cancelled.dispose();assert.equal(cancelled.acceptSaved(),false);assert.equal(cancelled.acceptCurrent(),false);
});

test("unavailable local storage leaves live API loading available",async()=>{
  const previous=globalThis.indexedDB;
  globalThis.indexedDB={open(){throw new Error('Private browsing or quota failure');}};
  try {assert.equal(await readReviewSummary({layout:{uid:'layout'}}),null);await writeReviewSummary({layout:{uid:'layout'}},cachedReviewFixture());}
  finally {if(previous===undefined)delete globalThis.indexedDB;else globalThis.indexedDB=previous;}
});

test("cache serialization rejects missing path or group references instead of inventing a route",()=>{
  const missingEdge=cachedReviewFixture();missingEdge.groups[0].route.load_ids=['missing'];
  assert.throws(()=>encodeReviewSummary(missingEdge),/unavailable pathway/);
  const missingGroup=cachedReviewFixture();missingGroup.loads[0].group_uids=['missing'];
  assert.throws(()=>encodeReviewSummary(missingGroup),/unavailable group/);
});

function pairGridUnits(pair, count) {
  return Array.from({length:count}, (_, i) => ({kind:"CABLE_LIST", cable_uids:[`c${pair}:${i}`], unit_uid:`u${pair}:${i}`,
    resolved_label:`Bundle ${i+1}`, layer:1, position:1, slot_width:1, slot_height:1,
    rack_pair:{source_cabinet_uid:"base",destination_cabinet_uid:`rack-${pair}`,label:`001 ↔ ${pair}`,cable_type:"MPO"},
    source_row_station_in:0,destination_row_station_in:pair * 100}));
}

test("nested grids calculate bundle layers and preserve every actual unit", () => {
  const source=[1,2,3,4,5,6].flatMap(pair=>pairGridUnits(pair,8));
  const recipe={...defaultPairGrid,inner:{columns:2,layers:4},pairs_across:3};
  const layout=layoutPairGrid(source,recipe,12,8);
  assert.deepEqual([layout.width,layout.height,layout.blockRows,layout.units.length],[6,8,2,48]);
  assert.equal(orderProblem(layout.units,12,8),null);
  assert.deepEqual(new Set(layout.units.map(u=>u.cable_uids[0])),new Set(source.map(u=>u.cable_uids[0])));
  const wide=layoutPairGrid(source,{...recipe,inner:{columns:4,layers:2}},12,8);
  assert.deepEqual([wide.width,wide.height],[12,4]);
  assert.deepEqual(layoutPairGrid([...source].reverse(),recipe,12,8),layout);
});

test("pair overrides and multi-cell footprints size each outer track; distance reverse keeps unknowns last", () => {
  const near=pairGridUnits(2,4), far=pairGridUnits(9,8), unknown=pairGridUnits(3,1);
  near[0].slot_width=2;
  delete unknown[0].destination_row_station_in;
  const recipe={...defaultPairGrid,inner:{columns:2,layers:2},pairs_across:2,pair_order:"ROW_DISTANCE",reverse_pairs:true,
    overrides:[{cabinet_uids:["rack-9","base"],columns:4,layers:2}]};
  const layout=layoutPairGrid([...near,...unknown,...far],recipe,12,8);
  assert.deepEqual(layout.blocks.map(b=>[b.label,b.position,b.layer,b.width,b.height]),[
    ["001 ↔ 9",1,1,4,2],["001 ↔ 2",5,1,3,2],["001 ↔ 3",1,3,2,2]]);
  assert.equal(orderProblem(layout.units,12,8),null);
  assert.equal(layoutPairGrid([...near,...unknown,...far],{...recipe,max_block_rows:1},12,8).unplaced[0].reason,"Exceeds the block-row limit.");
});

test("overflow and mixed-pair units remain unplaced instead of being dropped or split", () => {
  const mixed={...pairGridUnits(8,1)[0],rack_pair:null};
  const input=[...pairGridUnits(2,5),...pairGridUnits(3,4),mixed];
  const result=layoutPairGrid(input,{...defaultPairGrid,inner:{columns:2,layers:2},pairs_across:2},3,2);
  assert.equal(result.units.length,4);
  assert.equal(result.unplaced.length,6);
  assert.ok(result.unplaced.some(row=>row.unit===mixed));
  assert.ok(result.blocks[1].overflow);
});

test("nested grid packs LC above other bundle layers even when the bundle sort is reversed", () => {
  const units = pairGridUnits(8, 5);
  units[0].rack_pair.cable_type = "LC-TO-LC SMF";
  units[1].cable_class = "CROSS_SECTION_LC";
  for (const reverse_bundles of [false, true]) {
    const result = layoutPairGrid(units, { ...defaultPairGrid, reverse_bundles }, 12, 8);
    const lc = result.units.filter(unit => [units[0].unit_uid, units[1].unit_uid].includes(unit.unit_uid));
    const other = result.units.filter(unit => !lc.includes(unit));
    assert.ok(Math.min(...lc.map(unit => unit.layer)) >= Math.max(...other.map(unit => unit.layer)));
    assert.equal(result.units.length, units.length);
    assert.equal(units[0].layer, 1);
  }
});

test("section grouping preserves exact cells and marks overlapping pair envelopes as interleaved", () => {
  const [a, b] = pairGridUnits(2, 2), [c] = pairGridUnits(3, 1), [d] = pairGridUnits(4, 1);
  a.slot_width = 2;
  b.position = 4;
  [b.rack_pair.source_cabinet_uid, b.rack_pair.destination_cabinet_uid] = [b.rack_pair.destination_cabinet_uid, b.rack_pair.source_cabinet_uid];
  c.position = 3;
  d.position = 5; d.rack_pair = null;
  const before = structuredClone([a, b, c, d]);
  const groups = sectionRackPairs([a, b, c, d], 12, 8);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[0].bounds, { position: 1, layer: 1, slot_width: 4, slot_height: 1 });
  assert.deepEqual(groups[0].units, [a, b]);
  assert.deepEqual(groups.map(group => [group.rackPair, group.interleaved]), [[true, true], [true, true], [false, false]]);
  assert.deepEqual([a, b, c, d], before);
  assert.deepEqual([1, 26, 27, 52, 53].map(sectionColumn), ["A", "Z", "AA", "AZ", "BA"]);
});

test("section hierarchy groups by exact inventory type before splitting into rack pairs", () => {
  const [a, b] = pairGridUnits(2, 2), [c] = pairGridUnits(3, 1), [mixed] = pairGridUnits(4, 1);
  Object.assign(b, { position: 2, rack_pair: { ...b.rack_pair, cable_type: "LC-TO-LC SMF" } });
  c.position = 3;
  Object.assign(mixed, { position: 4, rack_pair: null });
  const groups = sectionCableTypes([a, b, c, mixed], 12, 8);
  assert.deepEqual(groups.map(group => group.cableType), ["MPO", "LC-TO-LC SMF", null]);
  assert.deepEqual(groups.map(group => sectionRackPairs(group.units, 12, 8).filter(pair => pair.rackPair).length), [2, 1, 0]);
  assert.deepEqual(groups[0].units, [a, c]);
  assert.equal(groups[0].interleaved, true);
  assert.equal(groups[1].bounds.position, 2);
});

test("type rules stay independent and placement finds the closest contiguous free box", () => {
  const lc = { ...pairGridUnits(2, 1)[0], inventory_cable_type: "LC" };
  const defaultRules = rulesForCableType(null, null);
  const lcRules = { ...defaultRules, pairs_across: 1 }, mpoRules = { ...defaultRules, pairs_across: 4 };
  const recipe = setCableTypeRules(setCableTypeRules(null, "LC", lcRules), "MPO", mpoRules);
  assert.deepEqual(rulesForCableType(recipe, "LC"), lcRules);
  assert.deepEqual(rulesForCableType(clearCableTypeRules(recipe, [lc]), "MPO"), mpoRules);
  assert.deepEqual(rulesForCableType(clearCableTypeRules(recipe, [lc]), "LC"), defaultRules);
  const fixed = [{ position: 2, layer: 1, slot_width: 1, slot_height: 2 }];
  const before = structuredClone(fixed);
  assert.deepEqual(placeCableTypeGrid(2, 2, 5, 3, fixed, fixed[0]), { position: 3, layer: 1 });
  assert.equal(placeCableTypeGrid(2, 2, 3, 2, fixed, fixed[0]), null);
  assert.deepEqual(fixed, before);
});

test("a cable type starts as one box and only an explicit split creates Box 2", () => {
  const [a, b] = pairGridUnits(2, 2);
  b.position = 2;
  assert.equal(sectionCableTypes([a, b], 12, 8).length, 1);
  const split = sectionCableTypes([a, { ...b, section_box: 2 }], 12, 8);
  assert.deepEqual(split.map(box => [box.label, box.box, box.units.length]), [["MPO · Box 1", 1, 1], ["MPO · Box 2", 2, 1]]);
  const recipe = setCableTypeRules(null, "MPO", { ...rulesForCableType(null, null), pairs_across: 1 }, 2);
  assert.equal(rulesForCableType(recipe, "MPO", 1).pairs_across, 3);
  assert.equal(rulesForCableType(recipe, "MPO", 2).pairs_across, 1);
});
