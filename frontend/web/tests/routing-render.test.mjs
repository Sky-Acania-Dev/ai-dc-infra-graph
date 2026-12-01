import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {build} from "esbuild";
import { pinchSchematicView, schematicViewport } from "../src/routing/schematicViewport.ts";
import { sectionRackPairs } from "../src/routing/sectionRackPairs.ts";
import { rulesForCableType, sectionCableTypes } from "../src/routing/sectionCableTypes.ts";

const require = createRequire(import.meta.url);
async function component(file, name, withI18n = false, extension = "tsx") {
  const path = resolve(`src/routing/${file}.${extension}`);
  const entry = withI18n ? {stdin: {contents: `import React from 'react'; import {${name} as Component} from ${JSON.stringify(path)}; import {I18nProvider} from ${JSON.stringify(resolve('src/i18n.tsx'))}; export function ${name}(props) {return React.createElement(I18nProvider, null, React.createElement(Component, props));}`, loader: "tsx", resolveDir: resolve(".")}} : {entryPoints: [path]};
  const result = await build({...entry, bundle: true, platform: "node", format: "cjs", packages: "external", write: false, logLevel: "silent", define: {"import.meta.env": "{}"}});
  const compiled = {exports: {}};
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, compiled, compiled.exports);
  return compiled.exports[name];
}
const Section = await component("SectionOccupationDiagram", "SectionOccupationDiagram");
const Editor = await component("BundleSectionEditor", "BundleSectionEditor");
const Connections = await component("ConnectionSettings", "ConnectionSettings");
const TierEditor = await component("TierEditor", "TierEditor");
const TierSections = await component("TierSectionDiagrams", "TierSectionDiagrams");
const SegmentCables = await component("SegmentCables", "SegmentCables");
const CableReviewPanel = await component("CableReviewPanel", "CableReviewPanel");
const CableReviewLayer = await component("CableReviewLayer", "CableReviewLayer");
const OverviewStrokes = await component("OverviewStrokes", "OverviewStrokes");
const CabinetConnectionsPanel = await component("../components/CabinetConnectionsPanel", "CabinetConnectionsPanel", true);
const CabinetDetailsPanel = await component("../components/CabinetDetailsPanel", "CabinetDetailsPanel", true);
const CabinetGraphics = await component("../components/CabinetGraphics", "CabinetGraphics");
const CabinetLayer = await component("CabinetLayer", "CabinetLayer");
const ManualBatchPanel = await component("ManualRouteBatchPanel", "ManualRouteBatchPanel");
const ManualLayer = await component("ManualRouteLayer", "ManualRouteLayer");
const RackPairCards = await component("RackPairRouteCards", "RackPairRouteCards");
const RouteCardActions = await component("RouteSelectionControls", "RouteCardActions");
const RouteSelectionBar = await component("RouteSelectionControls", "RouteSelectionBar");
const ConceptualGraph = await component("ConceptualGraph", "ConceptualGraph");
const PathwayInspector = await component("PathwayInspector", "PathwayInspector");
const ConceptualRoutingMap = await component("ConceptualRoutingMap", "ConceptualRoutingMap");
const useSchematicView = await component("useSchematicView", "useSchematicView", false, "ts");
const RoutingOverview = await component("RoutingOverview", "RoutingOverview");
const routingOverviewCounts = await component("RoutingOverview", "routingOverviewCounts");
const DataHallSectionTabs = await component("../components/DataHallSectionTabs", "DataHallSectionTabs");
const RouteManeuverSummary = await component("RouteManeuverSummary", "RouteManeuverSummary");
const RouteManeuverMarkers = await component("RouteManeuverMarkers", "RouteManeuverMarkers");
const routeStrokeLines = await component("RouteStroke", "routeStrokeLines");
const RoutingLoadStatus = await component("RoutingLoadStatus", "RoutingLoadStatus");
const JunctionPlan = await component("JunctionPlan", "JunctionPlan");
const JunctionPortSections = await component("JunctionPlan", "JunctionPortSections");
const movementOrder = await component("JunctionPlan", "movementOrder");
const CableUnitOrderEditor = await component("CableUnitOrderEditor", "CableUnitOrderEditor");
const PairGridCallout = await component("PairGridCallout", "PairGridCallout");
const RackPairSectionDetail = await component("RackPairSection", "RackPairSectionDetail");
const CableTypeSectionDetail = await component("CableTypeSectionDetail", "CableTypeSectionDetail");
const SpineCoreSectionProfile = await component("SpineCoreSectionProfile", "SpineCoreSectionProfile");

test("routing map transfers a rack press to pan and suppresses only the drag's pointer click", () => {
  for (const pointerType of ["mouse", "touch"]) {
    let view;
    function Harness() {
      view = useSchematicView(1200, 800, "cabinet-map");
      return null;
    }
    renderToStaticMarkup(React.createElement(Harness));
    const captures = [];
    const svg = {setPointerCapture: id => captures.push(["map", id])};
    const rack = {closest: () => rack, setPointerCapture: id => captures.push(["rack", id])};
    const press = {currentTarget: svg, target: rack, pointerId: 1, pointerType,
      isPrimary: true, button: 0, clientX: 20, clientY: 20};
    let blocked = 0;
    const click = {detail: 1, preventDefault: () => blocked++, stopPropagation: () => blocked++};

    view.pointerDown(press);
    view.pointerMove({...press, clientX: 22});
    view.pointerUp(press);
    view.clickCapture(click);
    assert.deepEqual(captures, [["rack", 1]], "A click or tap stays on the rack");
    assert.equal(blocked, 0);

    view.pointerDown(press);
    view.pointerMove({...press, pointerId: 2, clientX: 80});
    assert.deepEqual(captures, [["rack", 1], ["rack", 1]], "Other fingers cannot move the map");
    view.pointerMove({...press, clientX: 26});
    view.lostPointerCapture(press);
    view.pointerUp({...press, target: svg});
    assert.deepEqual(captures.at(-1), ["map", 1]);
    view.clickCapture({...click, detail: 0});
    assert.equal(blocked, 0, "Keyboard selection remains available");
    view.clickCapture(click);
    assert.equal(blocked, 2, "The drag does not select a rack or clear the previous selection");

    view.pointerDown(press);
    view.pointerUp(press);
    view.clickCapture(click);
    assert.equal(blocked, 2, "The next tap or click still selects");
  }
});

test("pinching uses two touches that started on the map and preserves one-finger pan on release", () => {
  let view;
  function Harness() {
    view = useSchematicView(1200, 800, "cabinet-map");
    return null;
  }
  renderToStaticMarkup(React.createElement(Harness));
  const captured = [];
  let pinchMoves = 0;
  const svg = {setPointerCapture: id => captured.push(["map", id]), getBoundingClientRect: () => {
    pinchMoves++;
    return {left:0,top:0,width:400,height:600};
  }};
  const rack = {setPointerCapture: id => captured.push(["rack", id])};
  const first = {currentTarget:svg,target:rack,pointerId:1,pointerType:"touch",
    isPrimary:true,button:0,clientX:20,clientY:20};
  const second = {...first,pointerId:2,isPrimary:false,clientX:80};
  const move = (pointer, dx) => view.pointerMove({...pointer,clientX:pointer.clientX + dx});

  view.pointerDown(second);
  move(second, 12);
  assert.deepEqual(captured, [], "A touch that started outside cannot start map zoom");

  view.pointerDown(first);
  move(second, 12);
  assert.equal(pinchMoves, 0, "An untracked touch cannot zoom the map");
  view.pointerDown(second);
  view.lostPointerCapture(first);
  move(second, 12);
  assert.deepEqual(captured, [["rack",1],["map",1],["map",2]]);
  assert.equal(pinchMoves, 2, "Both touches are checked against map bounds before pinch movement");

  view.pointerUp({...first,target:svg});
  view.lostPointerCapture({...first,target:svg});
  move(second, 15);
  assert.equal(pinchMoves, 2, "The remaining touch pans instead of zooming");
  view.pointerUp({...second,target:svg});
  let clicksBlocked = 0;
  const click = {detail:1,preventDefault() {},stopPropagation:() => clicksBlocked++};
  view.clickCapture(click);
  view.clickCapture(click);
  assert.equal(clicksBlocked, 2);
  view.pointerDown(first);
  view.pointerUp(first);
  view.clickCapture(click);
  assert.equal(clicksBlocked, 2, "A new tap can select a rack");
});

test("pinch zoom keeps the midpoint anchored across SVG letterboxing and zoom limits", () => {
  const view = { x:-100,y:20,w:1000,h:2000 };
  const frame = { left:30,top:80,width:400,height:600 };
  const from = { x:200,y:330 }, to = { x:260,y:290 };
  function mapPoint(box, finger) {
    const { scale, viewport } = schematicViewport(box, frame.width, frame.height);
    return {x:viewport.x + (finger.x - frame.left) / scale,y:viewport.y + (finger.y - frame.top) / scale};
  }
  const anchor = mapPoint(view, from);
  for (const [factor, expected] of [[0.5,500],[0.01,200],[1.5,1500],[9,3000]]) {
    const zoomed = pinchSchematicView(view, frame, from, to, factor, 3000);
    assert.equal(zoomed.w, expected);
    assert.equal(zoomed.h, expected * 2);
    const point = mapPoint(zoomed, to);
    assert.ok(Math.abs(point.x - anchor.x) < 1e-9);
    assert.ok(Math.abs(point.y - anchor.y) < 1e-9);
  }
});

test("a second touch cannot start zoom while the first finger is outside the map",()=>{
  let view;function Harness(){view=useSchematicView(1200,800,'cabinet-map');return null;}
  renderToStaticMarkup(React.createElement(Harness));
  const captures=[],svg={setPointerCapture:id=>captures.push(id),getBoundingClientRect:()=>({left:0,top:0,width:400,height:600})};
  const first={currentTarget:svg,target:svg,pointerId:1,pointerType:'touch',isPrimary:true,button:0,clientX:20,clientY:20};
  const second={...first,pointerId:2,isPrimary:false,clientX:80};
  view.pointerDown(first);view.pointerMove({...first,clientX:420});
  view.pointerDown(second);assert.equal(captures.includes(2),false);
  view.pointerUp(second);view.pointerMove(first);view.pointerDown(second);
  assert.equal(captures.includes(2),true,'Both fingers now lie inside the map');
});

test("every card route action edits all checked groups, including groups on other cards or pages",()=>{
  const groups=[{uid:'lc',source_cabinet_uid:'a',destination_cabinet_uid:'b',route_source:'DEFAULT'},
    {uid:'mpo',source_cabinet_uid:'a',destination_cabinet_uid:'b',route_source:'DEFAULT'},
    {uid:'other-page',source_cabinet_uid:'c',destination_cabinet_uid:'d',route_source:'MANUAL'}];
  const calls=[],toggles=[];let storage=0;
  const editor={groups,busy:false,begin:(ids,shared)=>calls.push({ids,shared}),toggle:uid=>toggles.push(uid),storage:{begin:()=>storage++}};
  const actions=RouteCardActions({editor,chosen:[groups[0]],pairLabel:'801 ↔ 811'});
  actions.props.children[1].props.onClick();
  assert.deepEqual(calls,[{ids:['lc','mpo','other-page'],shared:true}]);
  assert.equal(actions.props.children[1].props.children,'Change all 3 routes');
  actions.props.children[2].props.onClick();assert.equal(storage,1);
  actions.props.children[3].props.onClick();assert.deepEqual(toggles,['lc'],'Card Clear remains scoped to that card');
  const bar=RouteSelectionBar({editor,shown:[]});bar.props.children[1].props.onClick();
  assert.deepEqual(calls[1],calls[0]);assert.match(bar.props.className,/has-selection/);
  const html=renderToStaticMarkup(bar);
  assert.match(html,/3 selected cable groups · 2 rack pairs/);assert.match(html,/Assign U-turn \/ slack storage/);
  const single=RouteCardActions({editor:{...editor,groups:[groups[0]]},chosen:[groups[0]],pairLabel:'801 ↔ 811'});
  single.props.children[1].props.onClick();assert.deepEqual(calls[2],{ids:['lc'],shared:false});
});

test("rack-pair callout exposes both rule levels and blocks applying an incomplete grid", () => {
  const units = Array.from({length:5}, (_, i) => ({kind:"CABLE_LIST",unit_uid:`u${i}`,cable_uids:[`c${i}`],resolved_label:`Bundle ${i+1}`,
    layer:1,position:i+1,slot_width:1,slot_height:1,rack_pair:{source_cabinet_uid:"a",destination_cabinet_uid:"z",label:"001 ↔ 002"}}));
  const props={units,columns:6,rows:4,reference:{column_1_is_inner:true,column_1_direction:"NORTH"},canManage:true,reversed:false};
  const recipe={version:1,inner:{columns:2,layers:2},pairs_across:1,max_block_rows:null,pair_order:"RACK_PAIR",bundle_order:"TYPE",overrides:[]};
  const overflow=renderToStaticMarkup(React.createElement(PairGridCallout,{...props,recipe}));
  assert.match(overflow,/Bundles within each pair/);
  assert.match(overflow,/Rack pairs within the groove/);
  assert.match(overflow,/4 placed · 1 unplaced/);
  assert.match(overflow,/<button type="button" disabled="">Apply to section draft<\/button>/);
  const fits=renderToStaticMarkup(React.createElement(PairGridCallout,{...props,recipe:{...recipe,inner:{columns:2,layers:4}}}));
  assert.match(fits,/5 placed · 0 unplaced/);
  assert.match(fits,/<button type="button">Apply to section draft<\/button>/);
});

test("FDP map tiles display rack identity above type and put the position in details", (context) => {
  const cabinet = { cabinet_uid: "DH1-1:883", cabinet_id: "883", rack_tag: "FDP-A1", data_hall_id: "DH1-1",
    category: "FDP", cabinet_group: "", lifecycle_status: "not_installed", max_rack_unit: 48 };
  const emptySlot = { ...cabinet, cabinet_uid: "DH1-1:881", cabinet_id: "881", rack_tag: null, category: "N/A" };
  const placeholder = { ...emptySlot, cabinet_uid: "DH1-1:882", cabinet_id: "882" };
  const positions = [{ cabinet, x: 0, y: 0 }, { cabinet: emptySlot, x: 48, y: 0 },
    { cabinet: placeholder, x: 96, y: 0, vacatedRackId: "883" }];
  const graphics = {
    positions, settings: { cellWidth: 48, cellHeight: 30, cabinetIdFontSize: 12, cabinetTypeFontSize: 8 },
    progressDisplay: "text", selectedCabinetUids: new Set(), connectedCabinetUids: new Set(),
    addedCabinetUids: new Set(), removedCabinetUids: new Set(), lostConnectedCabinetUids: new Set(),
    connectedCabinetCounts: new Map(), addedConnectedCabinetCounts: new Map(), reducedConnectedCabinetCounts: new Map(),
    changeOrderStats: new Map(),
  };
  const html = renderToStaticMarkup(React.createElement(CabinetGraphics, graphics));
  assert.match(html, /class="cabinet-id"[^>]*>FDP-A1<\/text><text class="cabinet-type"[^>]*>FDP<\/text>/);
  assert.match(html, /class="cabinet-id"[^>]*>881<\/text><text class="cabinet-type"[^>]*>N\/A<\/text>/);
  assert.match(html, /aria-label="Rack 883 · N\/A" role="img"/);
  assert.match(html, /class="cabinet-id"[^>]*>883<\/text><text class="cabinet-type"[^>]*>N\/A<\/text>/);
  assert.doesNotMatch(html, /Select cabinet 882/);
  const progress = renderToStaticMarkup(React.createElement(CabinetGraphics, { ...graphics, progressDisplay: "termination" }));
  assert.match(progress, /class="cabinet-id"[^>]*>883<\/text><text class="cabinet-type"[^>]*>N\/A<\/text>/);

  const routingHtml = renderToStaticMarkup(React.createElement(CabinetLayer, {
    tiles: positions.map(position => ({ ...position, width: 48, height: 30, enabled: true })),
    scale: 1, horizontal: true, interaction: { selected: new Set() },
  }));
  assert.match(routingHtml, />881<\/text>/);
  assert.match(routingHtml, />883 N\/A<\/text>/);

  const previousWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => "en" }, matchMedia: () => ({ matches: false }) };
  context.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  const detailHtml = renderToStaticMarkup(React.createElement(CabinetDetailsPanel, {
    detail: { cabinet, devices: [], stats: { devices: 0, ports: 0, cables: 0, cable_termination_percent: 0, cable_dress_percent: 0 } },
    selectedCabinetUids: [cabinet.cabinet_uid], selectedDeviceUids: [], connectedDeviceUids: new Set(),
    changeOrderStatsByCabinet: new Map(), lifecycleStatuses: [],
  }));
  assert.match(detailHtml, /<h1>FDP-A1<\/h1>/);
  assert.match(detailHtml, /<dt>Rack number<\/dt><dd>883<\/dd>/);
});

const rackPair = { source_cabinet_uid:"DH1-1:801", destination_cabinet_uid:"DH1-1:811", label:"801 ↔ 811" };
const sectionUnits = [
  {kind:"RACK_PAIR",unit_uid:"group-a",resolved_label:"801 ↔ 811 · MPO × 16",cable_count:16,cable_class:"MPO",
    source_rack_position:1,destination_rack_position:10,layer:1,position:1,slot_width:2,slot_height:1,rack_pair:rackPair},
  {kind:"RACK_PAIR",unit_uid:"group-b",resolved_label:"801 ↔ 811 · LC × 3",cable_count:3,cable_class:"LC",
    layer:2,position:2,slot_width:1,slot_height:1,rack_pair:rackPair},
];

test("actual ordering overview exposes one rack-pair box, Excel-style axes, and an empty grid",()=>{
  const value={version:'v',status:'DEFAULT',grid_columns:12,grid_rows:8,units:sectionUnits,reference:{column_1_direction:'NORTH',column_1_is_inner:true},errors:[]};
  const html=renderToStaticMarkup(React.createElement(CableUnitOrderEditor,{value,canManage:true,onSave:async()=>{}}));
  assert.match(html,/Flip source rack position order/);
  assert.match(html,/bundle-local ordering grid/);
  assert.equal((html.match(/aria-label="Inspect rack pair 801 ↔ 811"/g)??[]).length, 1);
  assert.match(html,/class="rack-pair-envelope"/);
  assert.match(html,/Columns A, B, C/);
  assert.doesNotMatch(html,/Selected bundle position|role="dialog"|Inspect bundle .*MPO/);
  assert.match(html,/Save this end/);
  const viewer=renderToStaticMarkup(React.createElement(CableUnitOrderEditor,{value:{...value,units:[]},canManage:false,onSave:async()=>{}}));
  assert.match(viewer,/Empty section/);assert.doesNotMatch(viewer,/Save this end/);
});

test("rack-pair callout shows bundle rectangles with type and actual cell keys", () => {
  const [group] = sectionRackPairs(sectionUnits, 12, 8);
  const drawing = { columns:12, rows:8, reversed:true, mode:"GRID" };
  const html = renderToStaticMarkup(React.createElement(RackPairSectionDetail, {group,drawing,selected:"group-b"}));
  assert.match(html,/role="dialog".*Rack pair 801 ↔ 811/);
  assert.match(html,/2 bundles · 19 cables/);
  assert.match(html,/Inspect bundle 801 ↔ 811 · LC × 3" aria-pressed="true"/);
  assert.match(html,/Cable type legend/);
  assert.match(html,/16 cables · A1 · 2 × 1 cells/);
  assert.match(html,/3 cables · B2 · 1 × 1 cells/);
  assert.ok(html.indexOf(">B</text>") < html.indexOf(">A</text>"));
});

test("topology overview opens by cable type and even a singleton type shows a rack-pair sub-box with rules", () => {
  const [mpo, lc] = sectionUnits.map(unit => ({ ...unit, cable_type: unit.cable_class }));
  const units = [mpo, lc];
  const value = {version:"v", status:"DEFAULT", grid_columns:12, grid_rows:8, units,
    reference:{column_1_direction:"NORTH", column_1_is_inner:true}, errors:[]};
  const html = renderToStaticMarkup(React.createElement(CableUnitOrderEditor, {value,canManage:true,groupByCableType:true}));
  assert.match(html, /Section grouped by cable type/);
  assert.equal((html.match(/Inspect cable type LC/g) ?? []).length, 1);
  assert.equal((html.match(/Inspect cable type MPO/g) ?? []).length, 1);
  assert.doesNotMatch(html, /Inspect rack pair|Open rack-pair grids/);
  const group = sectionCableTypes(units, 12, 8).find(group => group.cableType === "LC");
  const pairs = sectionRackPairs(group.units, 12, 8);
  const drawing = {columns:12, rows:8, reversed:false, mode:"GRID"};
  const detail = renderToStaticMarkup(React.createElement(CableTypeSectionDetail, {
    group,pairs,drawing,rules:{...rulesForCableType(null,null),pairs_across:2},customized:true,selected:null,
  }));
  assert.match(detail, /1 rack pair · 3 cables/);
  assert.match(detail, /Inspect rack pair 801 ↔ 811/);
  assert.match(detail, /Arrangement rules/);
  assert.match(detail, /Type-specific rules · 2 rack pairs across/);
  assert.doesNotMatch(detail, /MPO|Inspect bundle/);
  const selected = renderToStaticMarkup(React.createElement(CableTypeSectionDetail, {
    group,pairs,drawing,rules:rulesForCableType(null,null),activePair:pairs[0],selected:"group-b",
  }));
  assert.match(selected, /Inspect bundle 801 ↔ 811 · LC × 3" aria-pressed="true"/);
  const interleaved = renderToStaticMarkup(React.createElement(CableUnitOrderEditor, {
    value: { ...value, units:[mpo,lc,{...mpo,unit_uid:"other-mpo",position:4,layer:2,slot_width:1}] },
    canManage:false, groupByCableType:true,
  }));
  assert.match(interleaved, /Cable type groups.*MPO · 2 bundles.*Show interleaved cell positions/);
});

test("scoped rule preview blocks a box that collides with other cable types", () => {
  const [mpo, lc] = sectionUnits;
  const props = {units:[lc],columns:2,rows:1,reference:{column_1_is_inner:true,column_1_direction:"NORTH"},canManage:true,reversed:false,
    scope:{label:"LC",fixed:[mpo],previous:null}};
  const blocked = renderToStaticMarkup(React.createElement(PairGridCallout,props));
  assert.match(blocked, /LC arrangement rules/);
  assert.match(blocked, /No contiguous box fits/);
  assert.match(blocked, /<button type="button" disabled="">Apply to section draft<\/button>/);
  const free = renderToStaticMarkup(React.createElement(PairGridCallout,{...props,columns:3}));
  assert.match(free, /Section origin C1/);
  assert.match(free, /<button type="button">Apply to section draft<\/button>/);
});

test("Spine-to-Core profile keeps LC above and Cat6 below while reversing the sides", () => {
  const profile = {passage:"SOUTH",tray:"UPPER",outer_family:"A",inner_family:"B",routed_spine_core_count:128,
    routed_by_family:{A:128},lc_count:4,cat6_count:3};
  const html = renderToStaticMarkup(React.createElement(SpineCoreSectionProfile, {profile,reversed:true}));
  assert.match(html, /LC · 4 cables.*S-C ROCE · 128 cables.*Outer · A.*Inner · B.*Cat6 · 3 cables/);
  assert.match(html, /Inner space reserved for B/);
  const lower = renderToStaticMarkup(React.createElement(SpineCoreSectionProfile, {
    profile:{...profile,tray:"LOWER",routed_spine_core_count:0,routed_by_family:{}},reversed:false,
  }));
  assert.match(lower, /Lower tray design profile/);
  assert.match(lower, /S-C ROCE · drawn, route unresolved/);
});

function junctionExample() {
  const occupation={offset_across_in:4,offset_up_in:0,occupied_width_in:2,occupied_height_in:1,layer:1,position:2,slot_width:2,slot_height:1};
  const port=direction=>({direction,width_in:24,point:[0,0],inner_direction:null,placement_uid:null,placement_tier:1,occupation,label:direction});
  const movements=[{uid:'a',tier:1,label:'Actual LC group × 16',cable_class:'LC',path:'M -12 0 L 0 0 L 0 12',geometry_status:'RESOLVED',from_port:port('WEST'),to_port:port('SOUTH')},
    {uid:'b',tier:1,label:'Actual Cat6 group × 24',cable_class:'CAT6',path:'M 12 0 L -12 0',geometry_status:'RESOLVED',from_port:port('EAST'),to_port:port('WEST')}];
  return {area:{tier:1,bounds:{west_in:-12,east_in:12,north_in:-17,south_in:17},passage_width_in:34,cross_route_width_in:24,usable_height_in:null,
    display_tray_rectangles:[{x_in:-12,y_in:-17,width_in:24,height_in:34}],ports:['WEST','EAST','SOUTH'].map(direction=>({direction,width_in:24,label:direction,uid:direction}))},movements,
    statistics:{points:[{x_in:0,y_in:0,movement_uids:['a','b']}]},crossing_orders:[{above_connection_uid:'a',below_connection_uid:'b'}]};
}

test("junction section selection preserves every connected port section and grid/physical modes",()=>{
  const preview=junctionExample();let selected=null;
  const tree=JunctionPortSections({preview,selectedUid:null,onSelect:uid=>{selected=uid;},mode:'PHYSICAL'});
  const firstPort=tree.props.children[1][0];
  const svg=firstPort.props.children[2];
  svg.props.children[3][0].props.onClick();
  assert.equal(selected,'a','Section interaction selects a bundle, not an edge or a different node');
  for(const mode of ['PHYSICAL','GRID']) {
    const before=renderToStaticMarkup(React.createElement(JunctionPortSections,{preview,selectedUid:null,onSelect:()=>{},mode}));
    const after=renderToStaticMarkup(React.createElement(JunctionPortSections,{preview,selectedUid:selected,onSelect:()=>{},mode}));
    for(const html of [before,after])for(const direction of ['WEST','EAST','SOUTH'])assert.match(html,new RegExp(`aria-label="${direction} connection section"`));
    assert.equal((after.match(/class="junction-port-section"/g)??[]).length,3);
    assert.match(after,/Actual Cat6 group × 24/,'Unselected bundles remain in the connected section diagram');
    assert.match(after,/opacity="0.2"/);
    assert.doesNotMatch(after,/NaN|undefined/);
  }
});

test("junction plan uses square tray envelopes and reverses display stacking without changing geometry",()=>{
  const preview=junctionExample(),before=JSON.stringify(preview);
  assert.deepEqual(movementOrder(preview).map(m=>m.uid),['b','a']);
  assert.deepEqual(movementOrder(preview,true).map(m=>m.uid),['a','b']);
  const top=renderToStaticMarkup(React.createElement(JunctionPlan,{preview,selectedUid:'a',onSelect:()=>{},below:false}));
  const underside=renderToStaticMarkup(React.createElement(JunctionPlan,{preview,selectedUid:'a',onSelect:()=>{},below:true}));
  assert.match(underside,/scale\(-1 1\)/);assert.doesNotMatch(top,/scale\(-1 1\)/);
  assert.match(top,/Actual LC group × 16/);assert.match(top,/opacity="0.16"/);
  assert.doesNotMatch(top,/rx=|Cable length/);
  assert.equal(JSON.stringify(preview),before);
});

test("map loading notice distinguishes cold load, saved-route refresh, failure and ready state", () => {
  const props={loading:false,hasRoutes:false,error:'',onRetry:()=>{}};
  const render=values=>renderToStaticMarkup(React.createElement(RoutingLoadStatus,{...props,...values}));
  assert.equal(render({}),'');
  const cold=render({loading:true});
  assert.match(cold,/role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(cold,/Loading cable route data/); assert.match(cold,/map-loading-spinner/);
  assert.doesNotMatch(cold,/Retry loading|\d+%/);
  assert.match(render({layoutLoading:true}),/Loading routing layout/);
  const refresh=render({loading:true,hasRoutes:true});
  assert.match(refresh,/Updating cable routes/); assert.match(refresh,/Saved routes remain visible/);
  assert.doesNotMatch(refresh,/could not be loaded/);
  const failure=render({error:'Request failed'});
  assert.match(failure,/Cable route data could not be loaded/); assert.match(failure,/Retry loading/);
  assert.doesNotMatch(failure,/map-loading-spinner/);
  const saved=render({hasRoutes:true,error:'Request failed'});
  assert.match(saved,/Showing saved cable routes/); assert.match(saved,/route editing is unavailable/);
  assert.match(saved,/Retry loading/);
});

test("route section tabs keep filtered counts through navigation, including active and empty sections", () => {
  const counts=new Map([['DH1-1',3],['DH1-2',0],['DH1-3',2]]);
  let hall='DH1-1';
  const props=()=>({dataHall:hall,dataHalls:[...counts.keys()],label:'Data-hall sections',routingGroupCounts:counts,
    connectedDataHallCounts:new Map([['DH1-3',999]]),dataHallBadges:new Map([['DH1-3',{count:999,added:2,removed:1}]]),onDataHallChange:next=>{hall=next;}});
  const tree=DataHallSectionTabs(props());
  tree.props.children[2].props.onClick();
  assert.equal(hall,'DH1-3');
  const html=renderToStaticMarkup(React.createElement(DataHallSectionTabs,props()));
  assert.match(html,/aria-selected="true" title="2 filtered cable groups with a cabinet in DH1-3"/);
  assert.match(html,/aria-label="3 filtered cable groups">3<\/b>/);
  assert.match(html,/aria-label="0 filtered cable groups">0<\/b>/);
  assert.doesNotMatch(html,/999|has-positive-delta|has-negative-delta/);
  assert.deepEqual([...counts],[['DH1-1',3],['DH1-2',0],['DH1-3',2]]);
  const cabinetMode=renderToStaticMarkup(React.createElement(DataHallSectionTabs,{...props(),routingGroupCounts:null,dataHall:'DH1-1'}));
  assert.match(cabinetMode,/999\+2-1/);
  assert.doesNotMatch(cabinetMode,/filtered cable groups/);
  const neighbors=renderToStaticMarkup(React.createElement(DataHallSectionTabs,{...props(),routingGroupCounts:null,dataHallBadges:undefined}));
  assert.doesNotMatch(neighbors,/data-hall-graph-count/,'Current hall still suppresses its ordinary neighbor badge');
});

test("overview counts include local inventory, split special colors once, and distinguish manual assignments", () => {
  const group=(cable_class,count,route_source='DEFAULT',route={})=>({cable_class,count,route_source,route});
  const review={label:'All five sections',inventory_cable_count:182,routed_cable_count:23,unrouted_cable_count:13,same_cabinet_count:146,
    cable_types:{LC:96,'LC UPC Duplex SMF(OS2)':4,CAT6a:50,'MPO12-SMF':30,RJ12:2},
    groups:[group('LC',10),group('CROSS_SECTION_LC',5),group('LC_TRUNK_T2_T1_RO',4,'DEFAULT',null),group('MPO_TRUNK_T2_T1_RO',6),group('LC',2,'MANUAL'),group('MPO',1,'MANUAL',null)],
    loads:[{cable_count:999999}],notes:'Policy details'};
  const totals=routingOverviewCounts(review);
  assert.equal(totals.colors.LC,91); assert.equal(totals.colors.CROSS_SECTION_LC,5);
  assert.equal(totals.colors.LC_TRUNK_T2_T1_RO,4);
  assert.equal(totals.colors.MPO,24); assert.equal(totals.colors.MPO_TRUNK_T2_T1_RO,6);
  assert.equal(Object.values(totals.colors).reduce((a,b)=>a+b,totals.other),182);
  assert.deepEqual([totals.defaultRoutes,totals.defaultCables,totals.manualRoutes,totals.manualCables,totals.invalidManualRoutes],[3,21,2,3,1]);
  const html=renderToStaticMarkup(React.createElement(RoutingOverview,{review}));
  assert.match(html,/Routed cables/); assert.match(html,/Unrouted cables/);
  assert.match(html,/Default routes/); assert.match(html,/Manual routes/); assert.match(html,/1 invalid/);
  assert.match(html,/<details class="routing-overview-description"><summary>Description<\/summary>/);
  assert.match(html,/<span><i[^>]*><\/i>LC<\/span><b>91<\/b><\/button><\/li>/);
  assert.match(html,/<span><i[^>]*><\/i>LC trunk T2-T1-RO<\/span><b>4<\/b>/);
  assert.match(html,/All inventory cables/);
  assert.doesNotMatch(html,/Confirmed routes|NaN|undefined/);
  const selected=renderToStaticMarkup(React.createElement(RoutingOverview,{review,filter:'MANUAL',onFilterChange:()=>{}}));
  assert.equal((selected.match(/class="routing-overview-stat"/g)??[]).length,4);
  assert.equal((selected.match(/aria-pressed="true"/g)??[]).length,1);
  assert.match(selected,/aria-pressed="true"><span>Manual routes<\/span>/);
  assert.match(selected,/Manual routes selected/); assert.match(selected,/Clear filter/);
  const busy=renderToStaticMarkup(React.createElement(RoutingOverview,{review,disabled:true}));
  assert.equal((busy.match(/class="routing-overview-stat" aria-pressed="false" disabled=""/g)??[]).length,4);
  const legend=renderToStaticMarkup(React.createElement(RoutingOverview,{review,cableTypeFilter:['LC','MPO']}));
  assert.match(legend,/class="routing-legend-filter" aria-pressed="true"><span><i[^>]*><\/i>LC/);
  assert.match(legend,/class="routing-legend-filter" aria-pressed="true"><span><i[^>]*><\/i>MPO/);
  assert.equal((legend.match(/class="routing-legend-filter" aria-pressed="true"/g)??[]).length,2);
  assert.match(legend,/Show all cable types/);
});

test("zoomed-out strokes continue shrinking below the former minimum, including selected outlines", () => {
  const props={a:{x:0,y:0},b:{x:120,y:0},cableClasses:['LC','MPO','CAT6'],tier:2};
  const widths=[1,.4,.08,.02,.005].map(scale=>routeStrokeLines({...props,scale,selected:true}));
  for(let i=1;i<widths.length;i++) for(let lane=0;lane<widths[i].length;lane++) assert.ok(widths[i][lane].width<widths[i-1][lane].width);
  assert.ok(widths.at(-1)[1].width<.1);
  const full=routeStrokeLines({...props,scale:1});
  assert.equal(full.length,3); assert.equal(full[0].width,5);
  assert.deepEqual(full.map(line=>line.cableClass),['LC','MPO','CAT6']);
});

test("a single FDP mega trunk renders at full width and has a separate inventory count", () => {
  const cableClasses = ["FDP_MEGA_TRUNK", "LC"];
  for (const scale of [1, .08]) {
    const lanes = routeStrokeLines({a:{x:0,y:0},b:{x:100,y:0},tier:1,scale,cableClasses,
      cableCounts:new Map(cableClasses.map(kind => [kind, 1]))});
    assert.deepEqual(lanes.map(lane => lane.width), [5 * scale, 2.5 * scale]);
  }
  const counts = routingOverviewCounts({cable_types:{"FDP mega trunk":24},groups:[]});
  assert.equal(counts.colors.FDP_MEGA_TRUNK, 24);
  assert.equal(counts.other, 0);
});

test("map widths use each visible cable class count at the 128-cable cutoff", () => {
  const p = x => ({x_in:x,y_in:382,tier:1,passage_band_uid:"central",cabinet_uid:null});
  const group = (uid, cable_class, count) => ({uid,cable_class,count,
    source_cabinet_uid:"a",destination_cabinet_uid:"b",route:{points:[p(0),p(120)]}});
  const groups = [group("lc1","LC",64), group("lc2","LC",63),
    group("mpo1","MPO",64), group("mpo2","MPO",64), group("cat6","CAT6",129)];
  const tile = {cabinet:{cabinet_uid:"a"},rowUid:"row",x:20,y:10,width:30,height:20};
  const segment = {id:"shared",source:p(0),target:p(120),tier:1,edge_type:"PASSAGE",
    group_uids:groups.map(g=>g.uid),cable_classes:["LC","MPO","CAT6"],cable_count:384};
  const props = {data:{geometry:{bands:[],cabinet_rows:[{uid:"row",position_in_pair:"A"}]},cabinets:[tile.cabinet]},
    view:{cabinets:[tile],passageX:new Map([["central",10]]),stationY:x=>x},
    review:{groups,loads:[segment]},selectedGroupUid:null,onAttachment:()=>{}};
  const widths = (html, kind) => [...html.matchAll(/<(?:line|path) [^>]+>/g)]
    .filter(([tag]) => tag.includes(`data-cable-class="${kind}"`))
    .map(([tag]) => Number(tag.match(/stroke-width="([^"]+)"/)[1]));

  for (const scale of [1,.08]) {
    const render = selectionGroupUids => renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,selectionGroupUids}));
    const all = render(null);
    const expectedStrokes = scale === 1 ? 2 : 1; // Detail draws the pathway and cabinet connector separately.
    assert.deepEqual(widths(all,"LC"), Array(expectedStrokes).fill(2.5 * scale));
    assert.deepEqual(widths(all,"MPO"), Array(expectedStrokes).fill(5 * scale));
    assert.deepEqual(widths(all,"CAT6"), Array(expectedStrokes).fill(5 * scale));
    const filtered = render(new Set(["mpo1"]));
    assert.deepEqual(widths(filtered,"MPO"), Array(expectedStrokes).fill(2.5 * scale));
    assert.deepEqual(widths(filtered,"LC"), []);
  }
});

test("legend filtering removes other colors on shared routes and keeps map and cable cards consistent", () => {
  const p=x=>({x_in:x,y_in:382,tier:1,passage_band_uid:'central',cabinet_uid:null});
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'801',destination_cabinet_id:'811',start_tier:1,end_tier:1,count:2,cable_uids:[],route_source:'DEFAULT'};
  const group=(uid,cable_class)=>({...base,uid,cable_class,cable_type:cable_class,route:{points:[p(0),p(120)],planar_length_in:120}});
  const groups=[group('lc','LC'),group('mpo','MPO'),group('cat6','CAT6')];
  const load=(id,group_uids,cable_classes,x)=>({id,source:p(x),target:p(x+120),group_uids,cable_classes,cable_count:4,tier:1,edge_type:'PASSAGE'});
  const review={groups,cables:[],loads:[load('shared',['lc','mpo'],['LC','MPO'],0),load('lc-rest',['lc'],['LC'],120),load('excluded',['cat6'],['CAT6'],240)]};
  const props={data:{geometry:{bands:[],cabinet_rows:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},review,selectedGroupUid:null,onAttachment:()=>{}};
  for(const scale of [1,.08]) {
    const html=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,cableTypeFilter:['LC','MPO']}));
    assert.match(html,/data-cable-class="LC"/); assert.match(html,/data-cable-class="MPO"/);
    assert.doesNotMatch(html,/data-cable-class="CAT6"/);
    assert.doesNotMatch(html,/#ffcc66|data-route-muted=/,'Legend filters do not highlight every remaining segment or draw excluded cables');
    const status=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,summaryFilter:'ROUTED'}));
    assert.doesNotMatch(status,/#ffcc66/,'Summary-wide filtering must not add thousands of selection halos');
    const focused=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,cableTypeFilter:['LC'],focusedPairKey:JSON.stringify(['a','b'])}));
    assert.match(focused,/#ffcc66/,'An explicit rack-pair selection still has a route highlight');
  }
  const panel=renderToStaticMarkup(React.createElement(CableReviewPanel,{review,groups,cableTypeFilter:['LC','MPO'],focusedPairKey:JSON.stringify(['a','b']),onViewCables:()=>{}}));
  assert.match(panel,/View LC cable details/); assert.match(panel,/View MPO cable details/);
  assert.doesNotMatch(panel,/View CAT6 cable details/);
  assert.match(panel,/<b>LC · MPO<\/b>/);
  assert.match(panel,/Show all cable types/); assert.match(panel,/4 mapped cables/);
});

test("summary-filtered rack cards cannot expand to unrelated statuses on the same pair", () => {
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'801',destination_cabinet_id:'811',start_tier:1,end_tier:1,count:2,cable_uids:[]};
  const groups=[{...base,uid:'default',cable_type:'LC',route_source:'DEFAULT',route:{planar_length_in:120}},
    {...base,uid:'manual',cable_type:'MPO',route_source:'MANUAL',route:{planar_length_in:120}},
    {...base,uid:'unrouted',cable_type:'CAT6a',route_source:'DEFAULT',route:null}];
  const props={review:{groups,cables:[],unmapped_cable_count:8},groups,focusedPairKey:JSON.stringify(['a','b']),onViewCables:()=>{}};
  const manual=renderToStaticMarkup(React.createElement(CableReviewPanel,{...props,summaryFilter:'MANUAL'}));
  assert.match(manual,/View MPO cable details/);
  assert.doesNotMatch(manual,/View LC cable details|View CAT6a cable details/);
  assert.match(manual,/Matching cable types for this rack pair/);
  const unrouted=renderToStaticMarkup(React.createElement(CableReviewPanel,{...props,summaryFilter:'UNROUTED'}));
  assert.match(unrouted,/View CAT6a cable details/);
  assert.doesNotMatch(unrouted,/View LC cable details|View MPO cable details/);
  assert.match(unrouted,/2 mapped cables · 1 rack-pair\/type groups/);
  assert.match(unrouted,/Another 8 cables.*unmapped endpoints/);
  assert.match(unrouted,/No assigned path to highlight/);
});

test("summary map filters keep complete matching paths colored and unrouted focus mutes all paths", () => {
  const p=x=>({x_in:x,y_in:382,tier:1,passage_band_uid:'central',cabinet_uid:null});
  const group=(uid,cable_class,route_source,route)=>({uid,cable_class,source_cabinet_uid:'a',destination_cabinet_uid:'b',route_source,route:route ? {points:[p(0),p(120)]} : null});
  const load=(id,ids,classes,x)=>({id,source:p(x),target:p(x+120),group_uids:ids,cable_classes:classes,cable_count:4,tier:1,edge_type:'PASSAGE'});
  const review={groups:[group('default','LC','DEFAULT',{}),group('manual','MPO','MANUAL',{}),group('unrouted','CAT6','DEFAULT',null)],loads:[
    load('shared',['default','manual'],['LC','MPO'],0),load('default-rest',['default'],['LC'],120),load('manual-rest',['manual'],['MPO'],240)]};
  const props={data:{geometry:{bands:[],cabinet_rows:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},review,scale:1,selectedGroupUid:null,onAttachment:()=>{}};
  for (const scale of [1,.1]) {
    const defaults=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,summaryFilter:'DEFAULT'}));
    assert.match(defaults,/data-cable-class="LC"/); assert.doesNotMatch(defaults,/data-cable-class="MPO"/);
    assert.match(defaults,scale<.12 ? /stroke="#cbd2d9"/ : /stroke="#4b5057"/);
    const unrouted=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,summaryFilter:'UNROUTED'}));
    assert.doesNotMatch(unrouted,/data-cable-class=/); assert.match(unrouted,scale<.12 ? /stroke="#cbd2d9"/ : /stroke="#4b5057"/);
    const manual=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,scale,summaryFilter:'MANUAL',focusedPairKey:JSON.stringify(['a','b'])}));
    assert.match(manual,/data-cable-class="MPO"/); assert.doesNotMatch(manual,/data-cable-class="LC"/);
  }
});

test("pathway user guide is collapsed without hiding geometry", () => {
  const data={layout:{physical_hall_code:'DH1',row_pair_module_in:264,section_extra_gap_in:216},
    bands:[],cabinets:[],cross_routes:[],cabinet_rows:[],sections:[],vertical_transitions:[],
    geometry:{cabinet_rows:[],cross_routes:[],sections:[],gaps:[],bands:[],total_width_in:788,hall_length_in:11544}};
  const html=renderToStaticMarkup(React.createElement(PathwayInspector,{data,graph:{nodes:[],edges:[]},selection:null,segment:null,
    attachmentUid:null,canManage:false,busy:false,mutate:async()=>true,onSelect:()=>{},selectedPlacementUid:null,onSelectPlacement:()=>{}}));
  assert.match(html,/<details class="routing-guide"><summary>Inspect a pathway<\/summary>/);
  assert.match(html,/<details class="routing-geometry-summary" open="">/);
  assert.doesNotMatch(html,/Open geometric routing view/);
});

test("conceptual viewport keeps direct zoom controls and collapses section options instead of a tall toolbar", () => {
  const data={layout:{cabinets_per_row:10,cabinet_row_depth_in:24},cabinets:[],vertical_transitions:[],segment_annotations:[],
    geometry:{bands:[],sections:[],gaps:[],row_pairs:[],cabinet_rows:[],cross_routes:[],hall_length_in:0}};
  const html=renderToStaticMarkup(React.createElement(ConceptualRoutingMap,{data,graph:{nodes:[],edges:[]},tiers:new Set([1,2,3]),selection:null,
    onSelect:()=>{},initialSectionUid:'',cabinetInteraction:{selected:new Set(),connected:new Set()},
    settings:{cellWidth:46,cellHeight:30,hotAisleGap:10},renderCabinets:()=>null,segments:[],selectedSegmentId:null,onSelectSegment:()=>{},review:{groups:[],loads:[],cabinet_uids:[]},onReviewAttachment:()=>{}}));
  assert.match(html,/class="conceptual-map-controls"/);
  assert.match(html,/aria-label="Zoom in"/);
  assert.match(html,/Fit \/ reset view/);
  assert.match(html,/<details class="conceptual-view-options"><summary>Sections \/ focus/);
  assert.match(html,/class="routing-svg conceptual-svg"/);
  assert.doesNotMatch(html,/routing-view-footer|Geometric routing map|Review cable groups|NaN|undefined/);
  assert.ok(html.indexOf('actual-cable-review-layer')<html.indexOf('conceptual-graph-targets'));
  assert.ok(html.indexOf('conceptual-graph-targets')<html.indexOf('conceptual-cabinet-foreground'));
});

test("phone fitting retains actual cables, junction controls and manual targets beyond the requested viewBox", () => {
  const requested = {x: 0, y: 100, w: 1200, h: 1000};
  for (const {width, height, x, y} of [{width: 360, height: 600, x: 300, y: -200}, {width: 720, height: 300, x: -300, y: 300}]) {
    const {scale, viewport} = schematicViewport(requested, width, height);
    const p = station => ({x_in: station, y_in: x, tier: 1, passage_band_uid: 'central', cabinet_uid: null});
    const nodes = [y, y + 50].map((station, i) => ({...p(station), id: `n${i}`, station_in: station, passage_code: 'CENTRAL'}));
    const view = {cabinets: [], passageX: new Map([['central', x]]), stationY: station => station,
      projectNode: node => ({x: node.y_in, y: node.station_in})};
    const data = {cabinets: [], geometry: {bands: [], cabinet_rows: []}, vertical_transitions: []};
    const review = {groups: [], loads: [{id: 'load', source: p(y), target: p(y + 50), tier: 1, edge_type: 'PASSAGE',
      cable_classes: ['LC'], group_uids: [], cable_count: 4}]};
    const segment = {id: 'manual-segment', label: 'Visible phone pathway', source: p(y), target: p(y + 50), edge_type: 'PASSAGE'};
    const render = bounds => renderToStaticMarkup(React.createElement(React.Fragment, null,
      React.createElement(CableReviewLayer, {data, view, review, scale, viewport: bounds, selectedGroupUid: null, onAttachment: () => {}}),
      React.createElement(ConceptualGraph, {data, view, graph: {nodes, edges: []}, scale, viewport: bounds, tiers: new Set([1]), selection: null, onSelect: () => {}}),
      React.createElement(ManualLayer, {data, view, segments: [segment], preview: null, scale, viewport: bounds, disabled: false, onAppend: () => {}})));
    assert.doesNotMatch(render(requested), /data-cable-class="LC"|data-junction-hit-target|data-planning-segment-id/);
    const html = render(viewport);
    assert.match(html, /data-cable-class="LC"/);
    assert.equal((html.match(/data-junction-hit-target="true"/g) ?? []).length, 2);
    assert.match(html, /data-planning-segment-id="manual-segment"/);
    assert.doesNotMatch(html, /NaN|Infinity/);
  }
});

test("physical junction inspection shows every tier instead of one graph node's tier", () => {
  const band={uid:'central',kind:'PASSAGE',code:'CENTRAL',width_in:24,center_in:382,ordinal:2};
  const nodes=[1,2,3].map(tier=>({id:`node${tier}`,tier,passage_code:'CENTRAL',passage_band_uid:'central',station_in:900,x_in:900,y_in:382,label:null}));
  const data={layout:{physical_hall_code:'DH1',longitudinal_direction:'EAST',bottom_basket_elevation_in:98},
    bands:[band],geometry:{bands:[band],cabinet_rows:[],cross_routes:[],sections:[],gaps:[],hall_length_in:1000,total_width_in:788},
    passage_tiers:[1,2,3].map(tier=>({tier,passage_band_uid:'central',enabled:true,pathway_type:tier===1?'BASKET_TRAY':'LADDER_RACK',effective_elevation_in:98+(tier-1)*12})),
    cross_route_tiers:[],vertical_transitions:[],segment_annotations:[],bundle_placements:[],bundle_connections:[],cabinet_attachments:[],section_occupations:[],cabinets:[],cross_routes:[],cabinet_rows:[],sections:[]};
  const html=renderToStaticMarkup(React.createElement(PathwayInspector,{data,graph:{nodes,edges:[]},selection:{kind:'node',uid:'node1'},segment:null,attachmentUid:null,canManage:false,busy:false,mutate:async()=>true,onSelect:()=>{},onOpenRouting:()=>{},selectedPlacementUid:null,onSelectPlacement:()=>{},reviewGroupCount:406}));
  assert.match(html,/CENTRAL junction/);
  for(const tier of [1,2,3]) assert.match(html,new RegExp(`aria-label="T${tier} 12 by 8 occupation grid`));
  assert.match(html,/406 actual type\/rack-pair groups/);
  assert.doesNotMatch(html,/Junction.*Tier 1<\/h3>|Stable node ID/);
  const withOpening={...data,layout:{...data.layout,row_pair_module_in:264,section_extra_gap_in:216},vertical_transitions:[{uid:'opening',passage_band_uid:'central',station_in:900,lower_tier:1,upper_tier:2,enabled:true,label:'Measured opening'}]};
  const opening=renderToStaticMarkup(React.createElement(PathwayInspector,{data:withOpening,graph:{nodes,edges:[]},selection:{kind:'transition',uid:'opening'},segment:null,attachmentUid:null,canManage:false,busy:false,mutate:async()=>true,onSelect:()=>{},onOpenRouting:()=>{},selectedPlacementUid:null,onSelectPlacement:()=>{}}));
  assert.match(opening,/Inspect junction and bundle turns/);
});

test("unselected pathway summary carries overview status without requiring a cable inspector", () => {
  const data={layout:{physical_hall_code:'DH1',row_pair_module_in:264,section_extra_gap_in:216},
    bands:[],cabinets:[],cross_routes:[],cabinet_rows:[],sections:[],vertical_transitions:[],
    geometry:{cabinet_rows:[],cross_routes:[],sections:[],gaps:[],bands:[],total_width_in:788,hall_length_in:11544}};
  const html=renderToStaticMarkup(React.createElement(PathwayInspector,{data,graph:{nodes:[],edges:[]},selection:null,segment:null,
    attachmentUid:null,canManage:false,busy:false,mutate:async()=>true,onSelect:()=>{},onOpenRouting:()=>{},selectedPlacementUid:null,onSelectPlacement:()=>{},
    overview:React.createElement('p',{className:'actual-review-notice',role:'status'},'Full hall cable summary')}));
  assert.match(html,/Pathway metadata and geometry/);
  assert.match(html,/Full hall cable summary/);
  assert.match(html,/Geometric summary/);
  assert.doesNotMatch(html,/NaN|undefined/);
});

test("conceptual junctions have one click target across three graph tiers", () => {
  const nodes=[1,2,3].map(tier=>({id:`n${tier}`,tier,node_type:'JUNCTION',x_in:120,y_in:382,station_in:120,passage_code:'CENTRAL',passage_band_uid:'central'}));
  const html=renderToStaticMarkup(React.createElement(ConceptualGraph,{data:{vertical_transitions:[]},graph:{nodes,edges:[]},view:{projectNode:()=>({x:10,y:120})},scale:1,tiers:new Set([1,2,3]),selection:null,onSelect:()=>{}}));
  assert.equal((html.match(/data-physical-junction=/g)??[]).length,1);
  assert.equal((html.match(/role="button"/g)??[]).length,1);
  assert.match(html,/Tier 1 \/ Tier 2 \/ Tier 3/);
  assert.doesNotMatch(html,/Select node n[123]/);
});

test("an added rack tray is selectable on the conceptual map only when Tier 1 is visible", () => {
  const bottom = [10, 110].map((station, i) => ({id:`rack${i}`,tier:1,node_type:"RACK_TRAY_JUNCTION",station_in:station,
    x_in:station,y_in:360,label:`Rack ${1181 - i}`,vertical_transition_uids:[`jump${i}`]}));
  const nodes = [...bottom, ...bottom.flatMap(node => [2,3].map(tier => ({...node,id:`${node.id}-${tier}`,tier})))];
  const edge = {id:"rack-tray:1181:1180",edge_type:"RACK_TRAY",tier:1,label:"Rack 1181–1180 tray",planar_length_in:96,
    source_node_id:"rack0",target_node_id:"rack1"};
  const props = {data:{vertical_transitions:[]},graph:{nodes,edges:[edge]},view:{projectNode:node=>({x:70,y:node.station_in})},
    scale:1,selection:null,onSelect:()=>{}};
  const visible = renderToStaticMarkup(React.createElement(ConceptualGraph,{...props,tiers:new Set([1,2,3])}));
  assert.match(visible,/aria-label="Select Rack 1181–1180 tray · Tier 1"/);
  assert.equal((visible.match(/data-physical-junction=/g) ?? []).length,2);
  assert.match(visible,/Inspect Rack 1181 jumper/);
  assert.match(visible,/Rack 1181 jumper · Tier 1 \/ Tier 2 \/ Tier 3/);
  const upper = renderToStaticMarkup(React.createElement(ConceptualGraph,{...props,tiers:new Set([2])}));
  assert.match(upper,/Inspect Rack 1181 jumper/);
  assert.doesNotMatch(upper,/Rack 1181–1180 tray/);
});

test("compact openings stay outside the junction hit circle and retain separate adjacent-tier targets",()=>{
  const nodes=[1,2,3].map(tier=>({id:`n${tier}`,tier,node_type:'JUNCTION',x_in:120,y_in:17,station_in:120,passage_code:'NORTH',passage_band_uid:'north'}));
  const openings=[1,2].map(tier=>({uid:`opening${tier}`,passage_band_uid:'north',station_in:120,lower_tier:tier,upper_tier:tier+1,enabled:true}));
  const props={data:{bands:[{uid:'north',code:'NORTH'}],vertical_transitions:openings},graph:{nodes,edges:[]},view:{projectNode:()=>({x:10,y:120}),passageX:new Map([['north',10]]),stationY:()=>120},scale:.25,tiers:new Set([1,2,3]),selection:null,onSelect:()=>{},layer:'targets'};
  const html=renderToStaticMarkup(React.createElement(ConceptualGraph,props));
  assert.match(html, /cx="10" cy="120" r="32" fill="transparent" data-junction-hit-target/);
  assert.match(html, /<rect x="54" y="100" width="40" height="40" fill="transparent"/);
  assert.match(html, /<rect x="102" y="100" width="40" height="40" fill="transparent"/);
  assert.equal((html.match(/data-physical-opening=/g)??[]).length,2);
  assert.doesNotMatch(html,/<circle[^>]*class="routing-opening"/);
  const expanded=renderToStaticMarkup(React.createElement(ConceptualGraph,{...props,scale:1}));
  assert.match(expanded, /x1="10" y1="120" x2="50" y2="120" pointer-events="none"/);
  const ink=renderToStaticMarkup(React.createElement(ConceptualGraph,{...props,layer:'pathways'}));
  assert.doesNotMatch(ink,/data-physical-junction|data-physical-opening/);
});

test("manual pathway targets combine tiers while retaining each physical opening", () => {
  const p=(x,tier)=>({node_id:`${x}:${tier}`,x_in:x,y_in:382,tier,passage_band_uid:'central',cabinet_uid:null});
  const segments=[1,2,3].map(tier=>({id:`edge${tier}`,segment_id:'physical',label:'Central R1–2',source:p(0,tier),target:p(120,tier),tier,edge_type:'PASSAGE'}));
  const html=renderToStaticMarkup(React.createElement(ManualLayer,{data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},segments,preview:null,scale:1,onAppend:()=>{},onSegments:()=>{},disabled:false,tiers:new Set([1,2,3])}));
  assert.equal((html.match(/class="manual-segment-target"/g)??[]).length,1);
  assert.match(html,/aria-label="Route via Central R1–2"/);
});

test("full inventory rack cards paginate and expose search instead of rendering the whole hall", () => {
  const groups = Array.from({length:500},(_,i)=>({uid:`g${i}`,source_cabinet_uid:`s${i}`,destination_cabinet_uid:`z${i}`,source_cabinet_id:String(i),destination_cabinet_id:String(i+801),cable_type:'LC',count:100,cable_uids:[],route:null,start_tier:2,end_tier:2,route_source:'DEFAULT'}));
  const html = renderToStaticMarkup(React.createElement(RackPairCards,{review:{groups,cables:[],scope:'hall'},groups,focusedKey:null,onFocus:()=>{},canManage:false,onViewCables:()=>{}}));
  assert.equal((html.match(/<article class="connection-item/g) ?? []).length,40);
  assert.match(html,/Find rack pair or cable type/);
  assert.match(html,/500 rack pairs · page 1 \/ 13/);
  assert.match(html,/Next rack pairs/);
});
const box = {uid: "g", tier: 1, label: "G1", cable_class: "LC", sourceAvailable: true, layer: 1, position: 1, slot_width: 3, slot_height: 2, offset_across_in: 0, offset_up_in: 0, occupied_width_in: 4, occupied_height_in: 2};
const span = {id: "span", passage_band_uid: "north", cross_route_uid: null, start_station_in: 0, end_station_in: 108, from_passage_band_uid: null, to_passage_band_uid: null};

const directions = {inner: "SOUTH", hasInner: true, axisStart: "NORTH"};
const sectionModel = {blocks: [box], parents: [], occupations: [], width_in: 34, reference: "Saved section", directions};

test("manual editor shows local next choices and disables incomplete batch saves", () => {
  const p = {node_id:'start',x_in:0,y_in:382,tier:1,passage_band_uid:'central',cabinet_uid:'s'};
  const path = {method:'MANUAL',points:[p],load_ids:[],segment_ids:[],planar_length_in:0,vertical_transition_count:0};
  const group = {uid:'g',source_cabinet_uid:'s',destination_cabinet_uid:'z',source_cabinet_id:'801',destination_cabinet_id:'811',cable_type:'LC',count:4,route_source:'DEFAULT',start_tier:1,end_tier:1};
  const editor = {selected:['g'],editing:true,active:group,activeUid:'g',groups:[group],complete:()=>false,completed:0,canSave:false,
    draft:{ids:[],startTier:1,endTier:1},preview:{complete:false,prefix:path,suggestion:{...path,planar_length_in:120},next_chains:[]},notes:'',busy:false,error:'',message:''};
  const html = renderToStaticMarkup(React.createElement(ManualBatchPanel,{editor,shownGroups:[group],canManage:true}));
  assert.match(html,/All clicks and suggestions stay local/);
  assert.match(html,/class="manual-save" disabled=""/);
  assert.match(html,/Fill remainder with A\*/);
  assert.match(html,/Source route tier/);
  assert.match(html,/Destination route tier/);
  const complete = renderToStaticMarkup(React.createElement(ManualBatchPanel,{editor:{...editor,canSave:true,completed:1,preview:{...editor.preview,complete:true,suggestion:null}},shownGroups:[group],canManage:true}));
  assert.match(complete,/Complete chain/);
  assert.doesNotMatch(complete,/class="manual-save" disabled=""/);
});

test("shared route editor shows required tiers, local progress, failures and an atomic save gate",()=>{
  const group={uid:'g',source_cabinet_id:'072',destination_cabinet_id:'885',cable_type:'LC',count:342};
  const second={...group,uid:'second',destination_cabinet_id:'887'};
  const required=[{id:'north',label:'North R8–9',segmentIds:['north-T1','north-T2'],tier:1}];
  const editor={editing:true,mode:'SHARED',active:group,activeUid:'g',groups:[group,second],complete:()=>false,
    completed:1,canSave:false,draft:{ids:[],startTier:1,endTier:1},preview:null,notes:'',busy:false,error:'',message:'',
    shared:{required,pending:true,checked:1,results:{},errors:{}}};
  const pending=renderToStaticMarkup(React.createElement(ManualBatchPanel,{editor,canManage:true}));
  assert.match(pending,/Shared required segments/);assert.match(pending,/A\* connects each group&#x27;s own endpoints locally/);
  assert.match(pending,/Start over with A\* shortest path/);
  assert.match(pending,/Cancel leaves saved routes unchanged/);
  assert.match(pending,/Required tier for segment 1/);assert.match(pending,/Planning locally · 1 \/ 2 groups checked/);
  assert.match(pending,/class="manual-save" disabled=""/);assert.doesNotMatch(pending,/Fill remainder with A\*/);
  const failed=renderToStaticMarkup(React.createElement(ManualBatchPanel,{editor:{...editor,shared:{...editor.shared,pending:false,checked:2,errors:{second:'Missing enabled opening'}}},canManage:true}));
  assert.match(failed,/Some groups need attention/);assert.match(failed,/Missing enabled opening/);
  assert.match(failed,/class="manual-save" disabled=""/);
  const ready=renderToStaticMarkup(React.createElement(ManualBatchPanel,{editor:{...editor,completed:2,canSave:true,shared:{...editor.shared,pending:false,checked:2}},canManage:true}));
  assert.match(ready,/2 \/ 2 routes ready through all required segments/);
  assert.doesNotMatch(ready,/class="manual-save" disabled=""/);
});

test("left legend filters constrain bulk rack-pair selection and keep hidden cable types out",()=>{
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'072',destination_cabinet_id:'885',
    route_source:'DEFAULT',count:10,cable_uids:[],start_tier:1,end_tier:1};
  const groups=[{...base,uid:'lc',cable_type:'LC UPC Duplex SMF(OS2)',cable_class:'LC_TRUNK_T2_T1_RO'},
    {...base,uid:'mpo',cable_type:'MPO12-SMF',cable_class:'MPO'},
    {...base,uid:'lc2',destination_cabinet_uid:'c',destination_cabinet_id:'887',cable_type:'LC UPC Duplex SMF(OS2)',cable_class:'LC_TRUNK_T2_T1_RO'}];
  const editor={groups:[],selected:[],editing:false,busy:false};
  const html=renderToStaticMarkup(React.createElement(CableReviewPanel,{review:{groups,cables:[]},groups,
    editor,canManage:true,onViewCables:()=>{},cableTypeFilter:['LC_TRUNK_T2_T1_RO']}));
  assert.match(html,/Select filtered groups on this page/);assert.match(html,/Edit all 0 selected routes/);
  assert.equal((html.match(/class="route-type-toggle"/g)??[]).length,2);
  assert.match(html,/Select LC UPC Duplex SMF\(OS2\) route · 072 ↔ 885/);
  assert.match(html,/Select LC UPC Duplex SMF\(OS2\) route · 072 ↔ 887/);
  assert.doesNotMatch(html,/Select MPO12-SMF route|View MPO12-SMF cable details/);
  const union=renderToStaticMarkup(React.createElement(CableReviewPanel,{review:{groups,cables:[]},groups,
    editor,canManage:true,onViewCables:()=>{},cableTypeFilter:['LC_TRUNK_T2_T1_RO','MPO']}));
  assert.equal((union.match(/class="route-type-toggle"/g)??[]).length,3);
});

test("shared map segments remain selectable after a complete preview and show required markers",()=>{
  const point=x=>({node_id:`p-${x}`,x_in:x,y_in:382,tier:1,passage_band_uid:'central',passage_code:'CENTRAL'});
  const edge={id:'required',segment_id:'required',label:'Central R3–4',source:point(240),target:point(360),edge_type:'PASSAGE',tier:1};
  const path={points:[point(240),point(360)],load_ids:['required']};
  const props={data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},segments:[edge],
    preview:{complete:true,prefix:path,suggestion:null,next_chains:[],destination:point(360)},scale:1,onAppend:()=>{},onSegments:()=>{},disabled:false,
    required:[{id:'required',label:'Central R3–4',segmentIds:['required'],tier:1}],batchPaths:[path]};
  const html=renderToStaticMarkup(React.createElement(ManualLayer,props));
  assert.match(html,/aria-label="Require Central R3–4" aria-disabled="false" aria-pressed="true"/);
  assert.match(html,/Add another visit/);assert.match(html,/Remove visits from the ordered stop list/);assert.match(html,/Other proposed batch routes/);
  assert.match(html,/text-anchor="middle"[^>]*>1<\/text>/);
  const initial=renderToStaticMarkup(React.createElement(ManualLayer,{...props,preview:null,required:[]}));
  assert.match(initial,/aria-label="Require Central R3–4" aria-disabled="false" aria-pressed="false"/);
  const repeated=renderToStaticMarkup(React.createElement(ManualLayer,{...props,required:[props.required[0],{...props.required[0],id:'return-visit'}]}));
  assert.match(repeated,/>1,2<\/text>/);
  assert.match(repeated,/Ordered visits 1, 2/);
});

test('saved route stops show direction, optional measurements and separate repeated occurrences',()=>{
  const p=x=>({node_id:`p-${x}`,x_in:x,y_in:382,tier:1,passage_band_uid:'central',cabinet_uid:null});
  const route={points:[p(0),p(120),p(0),p(240)],maneuvers:[
    {uid:'turn',kind:'U_TURN',after_edge_index:0,label:'Central R1–2',extra_length_in:96,position_in:24},
    {uid:'store',kind:'SLACK_STORAGE',after_edge_index:2,label:'Central R2–3',extra_length_in:null,position_in:null}]};
  const summary=renderToStaticMarkup(React.createElement(RouteManeuverSummary,{route}));
  assert.match(summary,/2 route storage stops/);assert.match(summary,/U-turn · reverse flow/);assert.match(summary,/Slack storage · continue flow/);
  assert.match(summary,/Extra stored length 8&#x27;-0&quot; per cable/);assert.match(summary,/Extra length unspecified/);
  const html=renderToStaticMarkup(React.createElement(RouteManeuverMarkers,{data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},
    groups:[{uid:'first',route},{uid:'second',route}],tiers:new Set([1]),scale:1}));
  assert.equal((html.match(/data-route-maneuver=/g)??[]).length,2);
  assert.match(html,/U-turn · opposite return flow.*2 groups/);assert.match(html,/Slack storage · continue flow/);
  assert.match(html,/schematic reversal at segment end/);
});

test("shared overview click targets do not spill into neighboring short segments or tier openings",()=>{
  const point=x=>({x_in:x,y_in:382,tier:1,passage_band_uid:'central',passage_code:'CENTRAL'});
  const edge=(id,a,b)=>({id,segment_id:id,label:id,source:point(a),target:point(b),edge_type:'PASSAGE',tier:1});
  const opening={id:'hole',label:'Opening',edge_type:'VERTICAL',vertical_transition_uid:'hole',source:point(247),target:{...point(247),tier:2}};
  const html=renderToStaticMarkup(React.createElement(ManualLayer,{data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},
    segments:[edge('before',240,247),edge('after',247,254),opening],preview:null,required:[],scale:1,onAppend:()=>{},onSegments:()=>{},disabled:false}));
  const rectangles=[...html.matchAll(/<rect[^>]* y="([^"]+)"[^>]* height="([^"]+)"[^>]*fill="transparent"/g)].map(m=>({y:Number(m[1]),height:Number(m[2])}));
  assert.equal(rectangles.length,2);
  assert.ok(rectangles[0].y+rectangles[0].height <= rectangles[1].y,'Adjacent short pathway targets must not overlap');
  assert.doesNotMatch(html,/Require Opening/);
});

test("manual SVG provides keyboard-accessible connected chain choices", () => {
  const p = x => ({node_id:`n-${x}`,x_in:x,y_in:382,tier:1,passage_band_uid:'central',passage_code:'CENTRAL',cabinet_uid:null});
  const chain = {id:'choice',label:'Central R1–2',points:[p(0),p(120)],load_ids:['edge'],vertical_transition_count:0,planar_length_in:120};
  const html = renderToStaticMarkup(React.createElement(ManualLayer,{data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},segments:[],preview:{prefix:{points:[p(0)]},suggestion:chain,next_chains:[chain],destination:p(120)},scale:1,onAppend:()=>{},disabled:false}));
  assert.match(html,/Append Central R1–2 to CENTRAL · Tier 1/);
  assert.match(html,/role="button" tabindex="0"/);
  assert.match(html,/stroke-dasharray="7 6"/);
  assert.match(html,/no request is sent/);
});
test("manual SVG makes distant enabled segments accessible and locks them after completion", () => {
  const p = (x,tier=1) => ({node_id:`n-${x}-${tier}`,x_in:x,y_in:382,tier,passage_band_uid:'central',passage_code:'CENTRAL',cabinet_uid:null});
  const segment={id:'remote',label:'Central R3–4',source:p(240),target:p(360),edge_type:'PASSAGE'};
  const props={data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},segments:[segment,{...segment,id:'hidden',source:p(240,2),target:p(360,2)}],
    preview:{complete:false,prefix:{points:[p(0)]},next_chains:[],destination:p(480)},scale:1,onAppend:()=>{},onSegment:()=>{},disabled:false,tiers:new Set([1])};
  const html=renderToStaticMarkup(React.createElement(ManualLayer,props));
  assert.match(html,/data-planning-segment-id="remote" data-physical-pathway="[^"]+" role="button" tabindex="0"/);
  assert.match(html,/aria-label="Route via Central R3–4"/);
  assert.match(html,/local A\* connects the closer reachable endpoint/);
  assert.match(html,/<rect x="1" y="231" width="18" height="138" fill="transparent"/);
  assert.doesNotMatch(html,/data-planning-segment-id="hidden"/);
  const complete=renderToStaticMarkup(React.createElement(ManualLayer,{...props,preview:{...props.preview,complete:true}}));
  assert.match(complete,/data-planning-segment-id="remote" data-physical-pathway="[^"]+" role="button" tabindex="-1"/);
  assert.match(complete,/aria-disabled="true"/);
});

test("section display mode renders only the selected representation", () => {
  const props = {tier: 1, model: sectionModel, mode: "GRID", reversed: false, onSelectPlacement: () => {}};
  const html = renderToStaticMarkup(React.createElement(Section, props));
  assert.match(html, /12W × 8H grid/);
  assert.doesNotMatch(html, /Physical rectangles/);
  assert.match(html, /3×2 cells/);
  assert.equal((html.match(/stroke="#cbd5e1"/g) ?? []).length, 96);
  assert.doesNotMatch(html, /NaN|undefined|null/);
  const physical = renderToStaticMarkup(React.createElement(Section, {...props, mode: "PHYSICAL"}));
  assert.match(physical, /Physical rectangles/);
  assert.match(physical, /Section height unknown/);
  assert.doesNotMatch(physical, /DEMO|Display.only/);
  assert.doesNotMatch(physical, /occupation grid|stroke="#cbd5e1"/);
  assert.match(physical, /Inspect rectangle G1/);
});

test("section grid displays the saved multi-cell bundle matrix without generating demo placement", () => {
  const cells=Array.from({length:8},(_,y)=>Array.from({length:12},(_,x)=>y<2 && x<3 ? 1 : 0));
  const model={...sectionModel,parents:[{uid:'section',tier:null,grid_columns:12,grid_rows:8}],occupations:[{segment_annotation_uid:'section',tier:1,cells,occupants:[{placement_uid:'g',value:1}]}]};
  const before=structuredClone(model);
  const html=renderToStaticMarkup(React.createElement(Section,{tier:1,model,mode:'GRID',reversed:false,onSelectPlacement:()=>{}}));
  assert.equal((html.match(/fill="#246bfe25"/g)??[]).length,6);
  assert.equal((html.match(/Inspect G1/g)??[]).length,1);
  assert.doesNotMatch(html,/DEMO|Display.only/);
  assert.deepEqual(model,before);
});

test("empty unconfigured segments still show an empty section in both display modes", () => {
  for (const mode of ["GRID", "PHYSICAL"]) {
    const html = renderToStaticMarkup(React.createElement(Section, {tier: null, model: {...sectionModel, blocks: []}, mode, reversed: false, onSelectPlacement: () => {}}));
    assert.match(html, /Unassigned tier section/);
    assert.match(html, /Empty section/);
    assert.match(html, /<svg/);
    assert.doesNotMatch(html, /T1 section|NaN|undefined/);
  }
});

test("reverse view mirrors a footprint and cardinal labels, without mirroring text", () => {
  const props = {tier: 1, model: sectionModel, mode: "PHYSICAL", onSelectPlacement: () => {}};
  const forward = renderToStaticMarkup(React.createElement(Section, {...props, reversed: false}));
  const reverse = renderToStaticMarkup(React.createElement(Section, {...props, reversed: true}));
  assert.match(forward, /Inner · South to Outer · North/);
  assert.match(reverse, /Outer · North to Inner · South/);
  assert.match(forward, /<rect x="45"/);
  assert.doesNotMatch(reverse, /<rect x="45"/);
  const central = renderToStaticMarkup(React.createElement(Section, {...props, model: {...sectionModel, directions: {...directions, inner: null, hasInner: false}}, reversed: false}));
  assert.match(central, /North to South/);
  assert.doesNotMatch(central, /Inner ·|Outer ·|Inner side not assigned/);
});

test("selected placement has a centered detail callout and leaves the section view controls in place", () => {
  const html = renderToStaticMarkup(React.createElement(TierSections, {data: {bands: []}, model: {...sectionModel, tiers: [1], records: [], markedClasses: {}, openings: []}, mode: "GRID", reversed: false, selectedPlacementUid: "g", onSelectPlacement: () => {}, onModeChange: () => {}, onReverse: () => {}}));
  assert.match(html, /Reverse section viewing direction/);
  assert.match(html, /Section display mode/);
  assert.match(html, /section-map-callout" role="dialog"/);
  assert.ok(html.indexOf("T1 section") < html.indexOf("Enlarged bundle section"));
  assert.match(html, /Enlarged G1 footprint/);
});


test("actual review groups show type detail actions and configured endpoint tiers without inline cables", () => {
  const group = {uid: 'g', source_cabinet_id: '001', destination_cabinet_id: '011', cable_type: 'LC-TO-LC SMF', cable_uids: ['actual-1'], count: 1, route: {method: 'ASTAR', planar_length_in: 120}};
  const cables = [{uid: 'actual-1', cable_type: 'LC-TO-LC SMF', cable_class: 'LC', source_cabinet_id: '001', destination_cabinet_id: '011', source_port_name: 'P1', destination_port_name: 'P2', source_label: 'A01', destination_label: 'Z01', notes: ''}];
  const html = renderToStaticMarkup(React.createElement(CableReviewPanel, {review: {cables}, groups: [group], selectedGroupUid: 'g', onGroup: () => {}, onViewCables: () => {}}));
  assert.match(html, /Suggested/);
  assert.match(html, /View LC-TO-LC SMF cable details/);
  assert.doesNotMatch(html, /actual-1|A01|connection-cable-row|Cable details/);
  assert.match(html, /unassigned/); assert.doesNotMatch(html, /fixture cable|Fake review/);
  assert.match(html, /Tier 1 → Tier 1/);
});

test("junction bundle filtering does not expand back into other types on the same rack pair",()=>{
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'801',destination_cabinet_id:'811',count:4,route_source:'MANUAL',manual_revision:1,cable_uids:[]};
  const lc={...base,uid:'lc',cable_type:'LC-TO-LC SMF'},mpo={...base,uid:'mpo',cable_type:'MPO12-SMF',count:72};
  const html=renderToStaticMarkup(React.createElement(CableReviewPanel,{review:{groups:[lc,mpo],cables:[],manual_group_count:2},groups:[lc],groupFilterUid:'lc',onViewCables:()=>{}}));
  assert.match(html,/Selected junction bundle · 4 actual cables/);
  assert.match(html,/View LC-TO-LC SMF cable details/);
  assert.doesNotMatch(html,/MPO12-SMF|All cable types for this rack pair/);
});

test("rack selection scopes the route list and bulk selection to incoming and outgoing cables plus legend filters",()=>{
  const group=(uid,a,b,type,count,route={method:'ASTAR',planar_length_in:120})=>({uid,source_cabinet_uid:a,destination_cabinet_uid:b,
    source_cabinet_id:a,destination_cabinet_id:b,cable_class:type,cable_type:type,cable_uids:[],count,
    route_source:'DEFAULT',start_tier:1,end_tier:1,route});
  const groups=[group('out','072','885','LC',10),group('in','885','072','CAT6',20),
    group('second','887','073','LC',5),group('wrong-type','072','889','MPO',128),
    group('unrelated','074','889','LC',90),group('unrouted','072','888','LC',4,null)];
  const props={review:{groups,cables:[]},groups,onViewCables:()=>{},selectedCabinetUids:new Set(['072','073']),
    summaryFilter:'ROUTED',cableTypeFilter:['LC','CAT6'],canManage:true,editor:{groups:[],selected:[],busy:false}};
  const html=renderToStaticMarkup(React.createElement(CableReviewPanel,props));
  assert.match(html,/2 selected racks · Routed cables · LC · Cat6/);
  assert.match(html,/35 mapped cables · 3 rack-pair\/type groups/);
  assert.match(html,/Clear rack filter/);
  assert.match(html,/Select LC route · 072 ↔ 885/);assert.match(html,/Select CAT6 route · 072 ↔ 885/);
  assert.match(html,/Select LC route · 073 ↔ 887/);
  assert.doesNotMatch(html,/Select MPO route|Focus rack pair 074 ↔ 889|Focus rack pair 072 ↔ 888/);
  const empty=renderToStaticMarkup(React.createElement(CableReviewPanel,{...props,selectedCabinetUids:new Set(['unused'])}));
  assert.match(empty,/1 selected rack/);assert.match(empty,/0 mapped cables · 0 rack-pair\/type groups/);
  assert.match(empty,/No matching actual cable groups/);assert.doesNotMatch(empty,/Focus rack pair/);
  const cleared=renderToStaticMarkup(React.createElement(CableReviewPanel,{...props,selectedCabinetUids:new Set()}));
  assert.match(cleared,/125 mapped cables · 4 rack-pair\/type groups/);
  assert.match(cleared,/Focus rack pair 074 ↔ 889/);assert.doesNotMatch(cleared,/Clear rack filter/);
});

test("focused rack-pair cards expose type squares and Set/Change actions without the old picker", () => {
  const base={source_cabinet_uid:'a',destination_cabinet_uid:'b',source_cabinet_id:'801',destination_cabinet_id:'811',start_tier:1,end_tier:1,count:4,route_source:'DEFAULT',manual_status:null,cable_uids:[]};
  const groups=[{...base,uid:'lc',cable_type:'LC'},{...base,uid:'mpo',cable_type:'MPO',route_source:'MANUAL',manual_revision:2}];
  const editor={selected:['lc'],groups:[groups[0]],busy:false};
  const props={review:{groups,cables:[]},groups:[groups[0]],focusedKey:JSON.stringify(['a','b']),onFocus:()=>{},editor,canManage:true,onViewCables:()=>{}};
  const html=renderToStaticMarkup(React.createElement(RackPairCards,props));
  assert.match(html,/Focus rack pair 801 ↔ 811" aria-pressed="true"/);
  assert.match(html,/Select LC route · 801 ↔ 811/);
  assert.match(html,/Select MPO route · 801 ↔ 811/);
  assert.match(html,/aria-label="Set route · 801 ↔ 811"/);
  assert.match(html,/View LC cable details/);
  assert.match(html,/View MPO cable details/);
  assert.doesNotMatch(html,/manual-group-picker|Actual cable group|Edit selected routes/);
  const changed=renderToStaticMarkup(React.createElement(RackPairCards,{...props,editor:{...editor,selected:['lc','mpo'],groups}}));
  assert.match(changed,/aria-label="Change all 2 routes · 801 ↔ 811"/);
  assert.match(changed,/2 types selected/);
  const viewer=renderToStaticMarkup(React.createElement(RackPairCards,{...props,canManage:false}));
  assert.match(viewer,/Focus rack pair/);
  assert.doesNotMatch(viewer,/type="checkbox"|route-card-edit/);
});

test("rack-pair map focus keeps its cable classes and renders unrelated shared routes grey", () => {
  const p=x=>({x_in:x,y_in:382,tier:1,passage_band_uid:'central',cabinet_uid:null});
  const group=(uid,cable_class,destination='b')=>({uid,cable_class,source_cabinet_uid:'a',destination_cabinet_uid:destination});
  const load=(id,group_uids,cable_classes,x)=>({id,source:p(x),target:p(x+120),group_uids,cable_classes,cable_count:4,tier:1,edge_type:'PASSAGE'});
  const review={groups:[group('lc','LC'),group('mpo','MPO'),group('other','CAT6','c')],cabinet_uids:[],loads:[load('shared',['lc','other'],['LC','CAT6'],0),load('mpo',['mpo'],['MPO'],120),load('other',['other'],['CAT6'],240)]};
  const props={data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},review,scale:1,selectedGroupUid:null,selectedLoadId:'other',focusedPairKey:JSON.stringify(['a','b']),onLoad:()=>{},onAttachment:()=>{}};
  const html=renderToStaticMarkup(React.createElement(CableReviewLayer,props));
  assert.equal((html.match(/data-route-muted="true"/g)??[]).length,1);
  assert.match(html,/data-cable-class="LC"/);
  assert.match(html,/data-cable-class="MPO"/);
  assert.doesNotMatch(html,/data-cable-class="CAT6"/);
  assert.match(html,/stroke="#4b5057"/);
  const all=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,focusedPairKey:null}));
  assert.doesNotMatch(all,/data-route-muted/);
  assert.match(all,/data-cable-class="CAT6"/);
});

test("selecting cabinets mutes unrelated cable types even on shared route segments", () => {
  const p=x=>({x_in:x,y_in:382,tier:2,passage_band_uid:'central',cabinet_uid:null});
  const groups=[{uid:'selected',cable_class:'LC',source_cabinet_uid:'801',destination_cabinet_uid:'811'},
    {uid:'incoming',cable_class:'MPO',source_cabinet_uid:'820',destination_cabinet_uid:'801'},
    {uid:'other',cable_class:'CAT6',source_cabinet_uid:'021',destination_cabinet_uid:'031'}];
  const load=(id,ids,classes,x)=>({id,source:p(x),target:p(x+120),group_uids:ids,cable_classes:classes,cable_count:10,tier:2,edge_type:'PASSAGE'});
  const props={data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},
    review:{groups,cabinet_uids:[],loads:[load('shared',['selected','other'],['LC','CAT6'],0),load('incoming',['incoming'],['MPO'],120),load('other',['other'],['CAT6'],240)]},
    scale:1,selectedGroupUid:null,selectedLoadId:null,onLoad:()=>{},onAttachment:()=>{},selectedCabinetUids:new Set(['801'])};
  const selected=renderToStaticMarkup(React.createElement(CableReviewLayer,props));
  assert.equal((selected.match(/data-route-muted="true"/g)??[]).length,1);
  assert.match(selected,/data-cable-class="LC"/); assert.match(selected,/data-cable-class="MPO"/); assert.doesNotMatch(selected,/data-cable-class="CAT6"/);
  const multi=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,selectedCabinetUids:new Set(['801','021'])}));
  assert.doesNotMatch(multi,/data-route-muted/); assert.match(multi,/data-cable-class="CAT6"/);
  const empty=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,selectedCabinetUids:new Set(['missing'])}));
  assert.equal((empty.match(/data-route-muted="true"/g)??[]).length,3); assert.doesNotMatch(empty,/data-cable-class=/);
});

test("large real cable groups stay summarized until their detail table is requested", () => {
  const cables = Array.from({length: 200}, (_, i) => ({uid: `actual-${i}`, cable_type: 'CAT6a', source_cabinet_id: '001', destination_cabinet_id: '002'}));
  const html = renderToStaticMarkup(React.createElement(SegmentCables, {inventoryCables: cables, onViewCables: () => {}}));
  assert.match(html, /200 cables/);
  assert.match(html, /View CAT6a cable details/);
  assert.doesNotMatch(html, /connection-cable-row|actual-\d|Show 60 more/);
});

test("pathway summaries combine both A/Z directions and defer individual cable lists", () => {
  const inventoryCables = [
    {uid: "a", cable_type: "LC", source_cabinet_id: "801", destination_cabinet_id: "811"},
    {uid: "b", cable_type: "LC", source_cabinet_id: "811", destination_cabinet_id: "801"},
    {uid: "c", cable_type: "CAT6a", source_cabinet_id: "801", destination_cabinet_id: "820"},
  ];
  const props = {inventoryCables, onViewCables: () => {}};
  const html = renderToStaticMarkup(React.createElement(SegmentCables, props));
  assert.match(html, /3 cables/);
  assert.match(html, /2 rack pairs/);
  assert.match(html, /<span>LC<\/span><b>2<\/b>/);
  assert.match(html, /Show rack pairs \(2\)/);
  assert.doesNotMatch(html, /connection-cable-row|meter|complete/);
  const pair = renderToStaticMarkup(React.createElement(SegmentCables, {...props, inventoryCables: inventoryCables.slice(0, 2)}));
  assert.match(pair, /801 ↔ 811/);
  assert.match(pair, /2 cables/);
  assert.equal((pair.match(/View LC cable details/g) ?? []).length, 1);
});

test("saved bundle membership cannot leak other segment cables into the detail list", () => {
  const inventoryCables = ["included", "excluded"].map(uid => ({uid, cable_type: "LC", source_cabinet_id: "021", destination_cabinet_id: "031"}));
  const html = renderToStaticMarkup(React.createElement(SegmentCables, {inventoryCables, members: {bundle: ["included"]}, bundleFilter: {uid: "bundle", label: "Saved bundle"}, onViewCables: () => {}}));
  assert.match(html, /1 cable in group/);
  assert.match(html, /View LC cable details/);
  assert.doesNotMatch(html, /excluded|fixture cable/);
  const empty = renderToStaticMarkup(React.createElement(SegmentCables, {inventoryCables, members: {}, bundleFilter: {uid: "missing", label: "Empty bundle"}, onViewCables: () => {}}));
  assert.match(empty, /0 cables in group/);
  assert.match(empty, /No actual cable members linked/);
  assert.doesNotMatch(empty, /connection-cable-row/);
});

test("cabinet cards preserve completion, type totals and cable actions after sharing presentation", () => {
  const previousWindow = globalThis.window;
  globalThis.window = {localStorage: {getItem: () => "en"}};
  try {
    const connection = {target_cabinet_uid: "LBB01:811", target_category: "Rack", target_cabinet_group: "Test", total_cables: 4, cable_type_counts: {LC: 4}, status_summary: {completed: 1, total: 4, status_counts: {}}};
    const detail = {cabinet: {cabinet_uid: "LBB01:801"}, stats: {connected_cabinets: 1}, intra_cabinet_connection: null, connections: [connection]};
    const html = renderToStaticMarkup(React.createElement(CabinetConnectionsPanel, {detail, selectedCabinetDetails: [], selectedDeviceDetails: [], deviceDetail: null, dataHallCableSummary: null, onViewCables: () => {}}));
    assert.match(html, /LBB01:811/);
    assert.match(html, /1\/4 complete/);
    assert.match(html, /<span>LC<\/span><button[^>]*class="cable-type-count"[^>]*aria-label="View LC cables · LBB01:811"[^>]*>4<\/button>/);
    assert.match(html, /class="detail-button"/);
    assert.equal((html.match(/class="connection-item/g) ?? []).length, 2);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("background cable counts are actions for internal, total external and individual halls", () => {
  const previousWindow = globalThis.window;
  globalThis.window = {localStorage: {getItem: () => "en"}};
  try {
    const bucket = (scope, hall, counts) => ({scope, target_data_hall: hall, total_cables: Object.values(counts).reduce((a,b)=>a+b,0),
      cable_type_counts: counts, status_summary: {completed: 0, total: 0, status_counts: {}}});
    const html = renderToStaticMarkup(React.createElement(CabinetConnectionsPanel, {detail: null, selectedCabinetDetails: [], selectedDeviceDetails: [], deviceDetail: null,
      dataHallCableSummary: {data_hall_id: "DH1-1", internal: bucket("internal", null, {LC: 2}),
        external: [bucket("external", "DH1-2", {LC: 3}), bucket("external", "DH1-3", {CAT6: 4})]},
      onViewCables: () => {}, onViewDataHallCables: () => {}}));
    assert.match(html, /aria-label="View LC cables · Inside DH1-1"/);
    assert.match(html, /aria-label="View LC cables · Total External"/i);
    assert.match(html, /aria-label="View CAT6 cables · Total External"/i);
    assert.equal((html.match(/class="cable-type-count"/g) ?? []).length, 3);
  } finally {globalThis.window = previousWindow;}
});

test("actual tier strokes defer selection to the shared physical pathway target", () => {
  const point = x => ({x_in:x, y_in:382, passage_band_uid:'central', cabinet_uid:null});
  const review = {groups:[], cabinet_uids:[], loads:[{id:'load', source:point(0), target:point(120), cable_classes:['LC'], group_uids:[], cable_count:4}]};
  const view = {cabinets:[], passageX:new Map([['central',10]]), stationY:x=>x};
  const html = renderToStaticMarkup(React.createElement(CableReviewLayer, {data:{geometry:{bands:[]}}, view, review, scale:1, selectedGroupUid:null, selectedLoadId:null, onLoad:()=>{}, onAttachment:()=>{}}));
  assert.match(html, /pointer-events="none"/);
  assert.doesNotMatch(html, /role="button"|tabindex=|Inspect actual cable segment/);
});

test("rectangle editor accepts feet/inches and does not treat rectangle-only records as grid placements", () => {
  const parent = {...span, uid: "a", tier: 1, grid_columns: 12, grid_rows: 8, section_height_in: 8, section_reference: "Toward NORTH", updated_at: "now"};
  const placement = {...box, segment_annotation_uid: "a", layer: null, position: null, slot_width: null, slot_height: null, source_kind: "MANUAL", source_uid: null};
  const data = {layout: {uid: "l"}, passage_tiers: [{uid: "t", passage_band_uid: "north", tier: 1, enabled: true}], cross_route_tiers: [], segment_annotations: [parent]};
  const html = renderToStaticMarkup(React.createElement(Editor, {data, segment: span, placement, busy: false, mutate: async () => true}));
  assert.match(html, /value="RECTANGLE" selected=""/);
  assert.match(html, /Across offset from inner edge/);
  assert.match(html, /101.6 mm/);
  assert.doesNotMatch(html, /Width in cells/);
  assert.match(html, /separate from elevation above finished floor/);
});

test("configuration handles empty connection and attachment inventories without inventing entries", () => {
  const data = {bundle_connections: [], cabinet_attachments: [], bundle_placements: [], segment_annotations: [], vertical_transitions: [], cabinets: []};
  const html = renderToStaticMarkup(React.createElement(Connections, {data, disabled: false, mutate: async () => true}));
  assert.match(html, /Bundle connections at junctions/);
  assert.match(html, /does not split the graph or add a node/);
  assert.match(html, /Select a saved placement/);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test("measured bottom/top elevation controls respect pathway scope and preserve unknown heights", () => {
  const layout = {bottom_basket_elevation_in: 98, north_south_top_elevation_in: 116};
  const records = [{uid: "bottom", tier: 1, pathway_type: "BASKET_TRAY", enabled: true, elevation_in: null, elevation_reference: "BOTTOM_BASKET", effective_elevation_in: 98}, {uid: "top", tier: 3, pathway_type: "LADDER_RACK", enabled: true, elevation_in: null, elevation_reference: null, effective_elevation_in: null}];
  const props = {kind: "passage", owner: "north", records, layout, disabled: false, mutate: async () => true};
  const north = renderToStaticMarkup(React.createElement(TierEditor, {...props, passageCode: "NORTH"}));
  assert.match(north, /Measured NORTH\/SOUTH top/);
  assert.match(north, /8&#x27;-2/);
  const central = renderToStaticMarkup(React.createElement(TierEditor, {...props, passageCode: "CENTRAL"}));
  assert.doesNotMatch(central, /value="NORTH_SOUTH_TOP"/);
  const unknown = renderToStaticMarkup(React.createElement(TierEditor, {...props, layout: {}, records: [records[0]]}));
  assert.match(unknown, /height unset/);
  assert.doesNotMatch(unknown, /value="0&#x27;-0/);
});

test("physical pathway focus highlights complete cable routes, both attachments, and only relevant types", () => {
  const p=(x,tier=2)=>({x_in:x,y_in:382,tier,passage_band_uid:'central',cabinet_uid:null});
  const group=(uid,cable_class,source,destination,points)=>({uid,cable_class,source_cabinet_uid:source,destination_cabinet_uid:destination,start_tier:2,end_tier:2,route:{points}});
  const groups=[group('lc','LC','a','b',[p(0),p(120),p(240),p(360)]),group('mpo','MPO','c','d',[p(120),p(480)]),group('cat6','CAT6','e','f',[p(240),p(600)])];
  const load=(id,ids,classes,a,b)=>({id,source:p(a),target:p(b),group_uids:ids,cable_classes:classes,cable_count:10,tier:2,edge_type:'PASSAGE'});
  const loads=[load('before',['lc'],['LC'],0,120),load('selected',['lc'],['LC'],120,240),load('after-shared',['lc','cat6'],['LC','CAT6'],240,360),load('junction-other-tier',['mpo'],['MPO'],120,480),load('unrelated',['cat6'],['CAT6'],480,600)];
  const tiles=groups.flatMap(g=>[g.source_cabinet_uid,g.destination_cabinet_uid]).map((uid,i)=>({cabinet:{cabinet_uid:uid},rowUid:'row',x:20+i*40,y:0,width:30,height:20}));
  const props={data:{geometry:{bands:[],cabinet_rows:[{uid:'row',position_in_pair:'A'}]},cabinets:tiles.map(t=>({...t.cabinet,cabinet_id:t.cabinet.cabinet_uid}))},view:{cabinets:tiles,passageX:new Map([['central',10]]),stationY:x=>x},review:{groups,loads},scale:1,selectedGroupUid:null,onAttachment:()=>{}};
  const render=selectionGroupUids=>renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,selectionGroupUids}));
  const segment=render(new Set(['lc']));
  // Three disjoint spans of the complete LC route, plus both cabinet takeoffs, remain colored.
  assert.equal((segment.match(/data-cable-class="LC"/g)??[]).length,5);
  assert.doesNotMatch(segment,/data-cable-class="CAT6"|data-cable-class="MPO"/);
  assert.equal((segment.match(/data-route-muted="true"/g)??[]).length,6);
  const junction=render(new Set(['lc','mpo']));
  assert.equal((junction.match(/data-cable-class="LC"/g)??[]).length,5);
  assert.equal((junction.match(/data-cable-class="MPO"/g)??[]).length,3);
  assert.doesNotMatch(junction,/data-cable-class="CAT6"/);
  const empty=render(new Set());
  assert.doesNotMatch(empty,/data-cable-class=/);
  assert.equal((empty.match(/data-route-muted="true"/g)??[]).length,11);
  const cleared=render(null);
  assert.doesNotMatch(cleared,/data-route-muted=/);
  assert.match(cleared,/data-cable-class="CAT6"/);
});

test("overview batches thousands of independent bundle strokes without connecting their gaps",()=>{
  const strokes=Array.from({length:2000},(_,i)=>({a:{x:i*20,y:0},b:{x:i*20+10,y:0},tier:2,cableClasses:['LC'],selected:false,muted:false}));
  const html=renderToStaticMarkup(React.createElement(OverviewStrokes,{strokes,scale:.08}));
  assert.equal((html.match(/<path /g)??[]).length,1);
  assert.equal((html.match(/M/g)??[]).length,2000);
  assert.match(html,/stroke-dasharray="11.6 6.4"/);
  assert.match(html,/vector-effect="non-scaling-stroke"/);
  assert.doesNotMatch(html,/NaN|Infinity|<line /);
});

test("compact overview preserves complete-route focus and greys unrelated types on shared spans",()=>{
  const p=x=>({x_in:x,y_in:382,tier:2,passage_band_uid:'central',cabinet_uid:null});
  const groups=[{uid:'lc',cable_class:'LC'},{uid:'other',cable_class:'CAT6'}];
  const load=(id,ids,x)=>({id,source:p(x),target:p(x+120),tier:2,edge_type:'PASSAGE',group_uids:ids,cable_classes:['LC','CAT6'],cable_count:4});
  const props={data:{geometry:{bands:[]}},view:{cabinets:[],passageX:new Map([['central',10]]),stationY:x=>x},review:{groups,loads:[load('selected',['lc','other'],0),load('tail',['lc'],120),load('unrelated',['other'],480)]},scale:.08,selectedGroupUid:null,selectionGroupUids:new Set(['lc']),onAttachment:()=>{}};
  const html=renderToStaticMarkup(React.createElement(CableReviewLayer,props));
  assert.match(html,/data-overview-mode="summary"/);assert.match(html,/data-cable-class="LC"/);assert.doesNotMatch(html,/data-cable-class="CAT6"/);
  assert.match(html,/data-route-muted="true"/);
  assert.match(html,/stroke="#ffcc66"/);
  const empty=renderToStaticMarkup(React.createElement(CableReviewLayer,{...props,selectionGroupUids:new Set()}));
  assert.doesNotMatch(empty,/data-cable-class=/);
});
