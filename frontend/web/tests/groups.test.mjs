import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {build} from "esbuild";
import {emptyCableGroupFilter, hallShortcuts, cableFilterProblem, cableGroupDefinition} from "../src/groups/cableGroupFilters.ts";

const require = createRequire(import.meta.url);
async function compiled(file) {
  const output = await build({entryPoints: [resolve(file)], bundle: true, platform: "node", format: "cjs", packages: "external",
    define: {"import.meta.env": "{}"}, write: false, logLevel: "silent"});
  const module = {exports: {}};
  new Function("require", "module", "exports", output.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
const {CableGroupFilterEditor, EndpointEditor, ChoiceList} = await compiled("src/groups/CableGroupFilterEditor.tsx");
const {EntityGroupsPanel} = await compiled("src/components/EntityGroupsPanel.tsx");
const api = await compiled("src/api.ts");

test("data hall type lists exclude other historical cable types while preserving server pagination", async () => {
  const previousFetch = globalThis.fetch;
  let url;
  globalThis.fetch = async request => {url = String(request); return {ok: true, json: async () => ({
    source_cabinet_uid: "DH1", target_cabinet_uid: "EXTERNAL", total_cables: 300, limit: 25, offset: 25, has_more: true,
    cables: [{uid: "selected", cable_type: "LC"}, {uid: "old-other-type", cable_type: "MPO", change_status: "red"}],
  })};};
  try {
    const result = await api.fetchDataHallCables("DH1", "external", "LC", null, 25, 25);
    assert.deepEqual(result.cables.map(cable => cable.uid), ["selected"]);
    assert.equal(result.total_cables, 300); assert.equal(result.has_more, true); assert.equal(result.offset, 25);
    const params = new URL(url, "https://test.invalid").searchParams;
    assert.equal(params.get("cable_type"), "LC"); assert.equal(params.get("scope"), "external");
  } finally {globalThis.fetch = previousFetch;}
});
const options = {racks: [{uid: "P:R1", rack_id: "001", hall_id: "DH1-1"}, {uid: "P:R2", rack_id: "011", hall_id: "DH1-2"}, {uid: "P:R3", rack_id: "111", hall_id: "DH10-1"}], cable_types: ["LC", "CAT6"], device_types: ["Leaf", "Spine"]};
const group = {uid: "g", project_uid: "P", name: "Fiber group", description: "", entity_type: "cable", metadata_json: {},
  members: [{entity_type: "cable", entity_uid: "C1"}], member_count: 1, associated_cabinet_uids: ["P:R1"]};

test("new cable filters default silently to all cables and do not share endpoint arrays", () => {
  const first = emptyCableGroupFilter(), second = emptyCableGroupFilter();
  assert.equal(first.direction, "either");
  assert.equal(cableFilterProblem(first), null);
  first.from_endpoint.rack_uids.push("P:R1");
  assert.deepEqual(first.to_endpoint.rack_uids, []);
  assert.deepEqual(second.from_endpoint.rack_uids, []);
  assert.equal(cableGroupDefinition(group), null);
});

test("hall shortcuts include physical halls and their sections, while empty explicit scopes are rejected", () => {
  assert.deepEqual(hallShortcuts(options.racks), ["DH1", "DH1-1", "DH1-2", "DH10", "DH10-1"]);
  const filter = emptyCableGroupFilter();
  filter.from_endpoint.kind = "racks";
  assert.match(cableFilterProblem(filter), /from rack/);
  filter.from_endpoint.rack_uids = ["P:R1"];
  filter.to_endpoint.kind = "hall";
  assert.match(cableFilterProblem(filter), /to data hall/);
});

test("rack and device controls expose hall shorthand, individual racks and optional endpoint models", () => {
  const endpoint = {...emptyCableGroupFilter().from_endpoint, kind: "racks", rack_uids: ["P:R2"]};
  const html = renderToStaticMarkup(React.createElement(EndpointEditor, {label: "From", value: endpoint, options, onChange: () => {}}));
  assert.match(html, /Racks in DH1<\/option>/);
  assert.match(html, /Racks in DH1-1/);
  assert.match(html, /From selected racks/);
  assert.match(html, /From device type \(optional\)/);
  assert.match(html, /All device types/);
  const choices = renderToStaticMarkup(React.createElement(ChoiceList, {label: "Racks", choices: [], selected: ["P:OLD"], emptyLabel: "None", onChange: () => {}}));
  assert.match(choices, /P:OLD \(unavailable\)/);
  assert.match(choices, /checked=""/);
});

test("filter forms keep automatic refresh opt-in and preserve legacy manual-only editing", () => {
  const fresh = renderToStaticMarkup(React.createElement(CableGroupFilterEditor, {projectUid: "P", onSave: async () => {}, onCancel: () => {}}));
  assert.match(fresh, /aria-label="Auto-update membership"/);
  assert.doesNotMatch(fresh, /aria-label="Auto-update membership" checked/);
  assert.match(fresh, /Membership changes when you apply filters/);
  assert.doesNotMatch(fresh, /Entity type|entity_type/);
  const manual = renderToStaticMarkup(React.createElement(CableGroupFilterEditor, {projectUid: "P", group, onSave: async () => {}, onCancel: () => {}}));
  assert.match(manual, /Save details/);
  assert.doesNotMatch(manual, /Auto-update membership/);
});

test("map rack buttons append distinct selected racks and preserve endpoint device filters", () => {
  const value = {...emptyCableGroupFilter().from_endpoint, kind: "racks", rack_uids: ["P:R1", "P:R2"], device_types: ["Leaf"]};
  let changed;
  const tree = EndpointEditor({label: "From", value, options, mapSelectedRackUids: ["P:R2", "P:R3", "P:R3", "OTHER:R1"], onChange: next => {changed = next;}});
  const button = tree.props.children.find(child => child?.type === "button");
  assert.equal(button.props["aria-label"], "Add selected map racks to From");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  assert.deepEqual(changed, {...value, kind: "racks", hall_id: "", rack_uids: ["P:R1", "P:R2", "P:R3"]});
  assert.deepEqual(value.rack_uids, ["P:R1", "P:R2"]);
});

test("map import replaces broad scopes and disables empty or unavailable map selections", () => {
  for (const kind of ["all", "hall"]) {
    const value = {...emptyCableGroupFilter().to_endpoint, kind, hall_id: "DH1", rack_uids: ["P:R1"]};
    let changed;
    const tree = EndpointEditor({label: "To", value, options, mapSelectedRackUids: ["P:R2"], onChange: next => {changed = next;}});
    tree.props.children.find(child => child?.type === "button").props.onClick();
    assert.deepEqual(changed.rack_uids, ["P:R2"]);
    assert.equal(changed.kind, "racks");
    assert.equal(changed.hall_id, "");
  }
  for (const selection of [[], ["OTHER:R1"]]) {
    const value = emptyCableGroupFilter().from_endpoint;
    const tree = EndpointEditor({label: "From", value, options, mapSelectedRackUids: selection, onChange: () => assert.fail("Empty selection must not change the filter")});
    const button = tree.props.children.find(child => child?.type === "button");
    assert.equal(button.props.disabled, true);
    button.props.onClick();
  }
});

test("saved filter groups retain individual cable actions alongside an accessible auto-update switch", () => {
  const defined = {...group, metadata_json: {cable_group_definition: {filter: emptyCableGroupFilter(), auto_update: true, included_cable_uids: [], excluded_cable_uids: []}}};
  const html = renderToStaticMarkup(React.createElement(EntityGroupsPanel, {projectUid: "P", groups: [defined], activeGroupUid: "g", selectedGroupUids: ["g"], selectedCableUids: ["C2"],
    selectionMode: "single", canManage: true, cableSourceGroups: [], isLoading: false, removingGroupUids: [], isCreatingFromCableGroup: false, isCreatingMissingCableGroups: false}));
  assert.match(html, /aria-label="Auto-update Fiber group" checked=""/);
  assert.match(html, /Add Selected/);
  assert.match(html, /Modify/);
  assert.match(html, /From: All racks/);
});

test("group API writes retain project scope, silent cable default and independent auto-update changes", async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {calls.push({url, init}); return {ok: true, json: async () => group};};
  try {
    await api.createEntityGroup({name: "Scope", project_uid: "P", cable_filter: emptyCableGroupFilter(), auto_update: false});
    const created = JSON.parse(calls[0].init.body);
    assert.equal(created.entity_type, "cable");
    assert.equal(created.project_uid, "P");
    assert.equal(created.auto_update, false);
    await api.updateEntityGroup("g", {auto_update: true});
    assert.deepEqual(JSON.parse(calls[1].init.body), {auto_update: true});
    await api.fetchEntityGroups("cable", "P");
    assert.match(calls[2].url, /project_uid=P/);
  } finally {globalThis.fetch = previousFetch;}
});
