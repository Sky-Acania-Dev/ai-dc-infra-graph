import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import {crewView, crewFit, individualFit, filterCrews, unassignedWorkers, ownsTask} from '../src/workforce/board.ts';

const at = Date.parse('2026-10-29T15:00:00Z');
const person = (uid, skills = [], extra = {}) => ({uid, display_name: uid, employee_uid: uid, user_uid: uid, active: true, employment_status: 'active', skills, trade: 'Fiber', company: 'Co', ...extra});
const people = [person('leader', ['patching']), person('member', ['rack_dressing']), person('flex', ['patching', 'rack_dressing']), person('leave', [], {active: false, employment_status: 'leave'})];
const crew = (uid, members = people.slice(0, 2)) => ({uid, name: uid, crew_type: 'Fiber', active: true, metadata_json: {}, members: members.map((p, i) => ({personnel_uid: p.uid, role_in_crew: i ? 'member' : 'lead', active: true, personnel: {display_name: p.display_name}}))});
const team = crew('Alpha');
const job = (extra = {}) => ({uid: 'job', title: 'Patch and dress', description: 'Instructions', task_type: 'combined', status: 'draft', priority: 'normal', is_flexible: true, claim_mode: 'either',
  assigned_crew_uid: null, assigned_personnel_uid: null, claimed_by_personnel_uid: null, work_area_uid: 'R1', shift_uid: 'DAY', required_skills: ['patching', 'rack_dressing'],
  published_at: '2026-10-29T14:00:00Z', created_at: '2026-10-29T14:00:00Z', claimed_at: null, started_at: null, submitted_at: null, reviewed_at: null, review_note: '', ...extra});
const deployment = {uid: 'deployment', crew_uid: 'Alpha', work_area_uid: 'R1', shift_uid: 'DAY', effective_at: '2026-10-29T12:00:00Z', ended_at: null};
const context = {employee_uid: 'leader', can_manage_hr: true, can_dispatch: true, can_review_production: true, reportable_crew_uids: ['Alpha'], visible_production_crew_uids: ['Alpha'], led_crew_uids: ['Alpha'],
  work_areas: [{uid: 'R1', room_id: 'DH1-1'}], shifts: [{uid: 'DAY', name: 'Day', start_time: '07:00', end_time: '15:30', timezone: 'America/Chicago'}],
  definitions: [{uid: 'combined', name: 'Patching & dressing', unit: 'racks', active: true, required_skills: ['patching', 'rack_dressing'], responsibilities: ['patching', 'rack_dressing']}], projects: []};

test('crew fit combines available members skills and ranks matching idle crews ahead of busy crews', () => {
  const idle = crewView(team, [], [deployment], people, at);
  const busy = crewView(crew('Busy'), [job({assigned_crew_uid: 'Busy', status: 'in_progress'})], [], people, at);
  assert.equal(crewFit(idle, job()).eligible, true);
  assert.equal(crewFit(idle, job()).tone, 'available');
  assert.equal(crewFit(busy, job()).tone, 'busy');
  assert.ok(crewFit(idle, job()).score > crewFit(busy, job()).score);
  assert.equal(idle.area, 'R1'); assert.equal(idle.shift, 'DAY');
});

test('vacation, unavailable leadership and missing skills prevent matching', () => {
  const off = crewView({...team, metadata_json: {availability: 'unavailable', availability_note: 'Vacation'}}, [], [], people, at);
  assert.equal(crewFit(off, job()).eligible, false);
  assert.match(off.reason, /Vacation/);
  const absent = crewView(team, [], [], people.map(p => p.uid === 'leader' ? {...p, active: false, employment_status: 'leave'} : p), at);
  assert.equal(absent.available, false);
  assert.equal(crewFit(crewView(team, [], [], people, at), job({required_skills: ['splicing']})).eligible, false);
  assert.equal(crewFit(crewView(team, [], [], people, at), job({claim_mode: 'individual'})).eligible, false);
});

test('crew filtering honors shift, location and work type and omits expired deployments', () => {
  const a = crewView(team, [job({assigned_crew_uid: 'Alpha', status: 'assigned'})], [deployment], people, at);
  const b = crewView(crew('Bravo'), [], [{...deployment, crew_uid: 'Bravo', ended_at: '2026-10-28T15:00:00Z'}], people, at);
  assert.equal(b.area, null);
  assert.deepEqual(filterCrews([b, a], {area: 'R1', shift: 'DAY', work: 'combined'}, job(), 'fit').map(v => v.crew.uid), ['Alpha']);
});

test('individuals are views of employees and roster candidates exclude current members', () => {
  assert.deepEqual(unassignedWorkers(people, [team]).map(p => p.uid), ['flex', 'leave']);
  assert.equal(individualFit(people[2], [], job()).eligible, true);
  assert.equal(individualFit(people[2], [], job({claim_mode: 'crew'})).eligible, false);
  assert.equal(individualFit(people[3], [], job()).tone, 'unavailable');
  assert.equal(ownsTask(job({assigned_crew_uid: 'Alpha'}), context), true);
  assert.equal(ownsTask(job({assigned_crew_uid: 'Bravo'}), context), false);
});

const require = createRequire(import.meta.url);
async function component(file, name) {
  const output = await build({entryPoints: [resolve('src/workforce/' + file + '.tsx')], bundle: true, platform: 'node', format: 'cjs', packages: 'external',
    loader: {'.css': 'empty'}, define: {'import.meta.env': '{}'}, write: false, logLevel: 'silent'});
  const compiled = {exports: {}};
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(require, compiled, compiled.exports);
  return compiled.exports[name];
}
const Page = await component('WorkforcePage', 'WorkforcePage');
const Assignments = await component('AssignmentBoard', 'AssignmentBoard');
const Crews = await component('CrewBoard', 'CrewBoard');
const Production = await component('ProductionPage', 'ProductionPage');
const shared = {context, employees: people, crews: [team], tasks: [job()], deployments: [deployment], scope: '?project_uid=P', run: async work => work(), busy: false, project: 'P'};

test('workforce starts with Assignments and integrates the individual queue without a Task Pool tab', () => {
  const html = renderToStaticMarkup(React.createElement(Page, {project: 'P', user: null}));
  assert.ok(html.indexOf('>Assignments</button>') < html.indexOf('>Crews</button>'));
  assert.ok(html.indexOf('>Crews</button>') < html.indexOf('>Production</button>'));
  assert.ok(html.indexOf('>Production</button>') < html.indexOf('>Employees</button>'));
  assert.doesNotMatch(html, />Task pool<|>Task Pool</);
  assert.match(html, /aria-current="page"[^>]*>Assignments/);
});

test('assignment board exposes draggable jobs and claim actions only for represented subjects', () => {
  const html = renderToStaticMarkup(React.createElement(Assignments, shared));
  assert.match(html, /draggable="true"/);
  assert.match(html, /Claim for my crew/);
  assert.match(html, /crews of 1/);
  const other = renderToStaticMarkup(React.createElement(Assignments, {...shared, context: {...context, employee_uid: 'flex', led_crew_uids: []}}));
  assert.doesNotMatch(other, />Claim for my crew</);
  assert.match(other, /claims for this crew/);
  assert.match(other, /Claim for myself/);
});

test('roster has a worker rail and drag controls while members receive a read-only view', () => {
  const html = renderToStaticMarkup(React.createElement(Crews, shared));
  assert.match(html, /Unassigned workers/); assert.match(html, /draggable="true"/); assert.match(html, /roster drop area/);
  const member = renderToStaticMarkup(React.createElement(Crews, {...shared, context: {...context, can_manage_hr: false, led_crew_uids: []}}));
  assert.doesNotMatch(member, /draggable="true"|>Create crew<|>Update availability</);
});

test('manager sees review actions and originals; members see reports without edit controls', () => {
  const entry = {uid: 'report', crew_uid: 'Alpha', task_type: 'combined', work_area_uid: 'R1', work_date: '2026-10-29', unit: 'racks', reported_quantity: 10, labor_hours: 8,
    effective_reported_quantity: 10, effective_labor_hours: 8, accepted_quantity: null, review_status: 'pending', reported_by: 'leader', note: 'Observed', qc_history: [], qc_review: null};
  const manager = renderToStaticMarkup(React.createElement(Production, {...shared, entries: [entry], summary: [], user: {uid: 'manager'}}));
  assert.match(manager, /Accept report/); assert.match(manager, />Modify</); assert.match(manager, />Deny</);
  const member = renderToStaticMarkup(React.createElement(Production, {...shared, context: {...context, can_review_production: false, reportable_crew_uids: []}, entries: [entry], summary: [], user: {uid: 'member'}}));
  assert.match(member, /Read-only view/); assert.match(member, /Reported output/);
  assert.doesNotMatch(member, /Accept report|>Modify<|>Deny<|Submit production report/);
  const leader = renderToStaticMarkup(React.createElement(Production, {...shared, context: {...context, can_review_production: false}, entries: [entry], summary: [], user: {uid: 'leader'}}));
  assert.match(leader, /Submit production report/);
  assert.doesNotMatch(leader, /Accept report|>Modify<|>Deny</);
});

async function eventComponent(file, name, firstState) {
  const output = await build({entryPoints: [resolve('src/workforce/' + file + '.tsx')], bundle: true, platform: 'node', format: 'cjs', packages: 'external',
    define: {'import.meta.env': '{}'}, write: false, logLevel: 'silent'});
  let hook = 0;
  const isolatedReact = {...React, useState: initial => [hook++ === 0 && firstState !== undefined ? firstState : initial, () => {}], useEffect: () => {}};
  const compiled = {exports: {}};
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(id => id === 'react' ? isolatedReact : require(id), compiled, compiled.exports);
  return compiled.exports[name];
}
function findElement(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) {for (const child of tree) {const found = findElement(child, predicate); if (found) return found;} return null;}
  if (predicate(tree)) return tree;
  if (typeof tree.type === 'function') return findElement(tree.type(tree.props), predicate);
  return findElement(tree.props?.children, predicate);
}

test('real drop handlers submit the chosen job for its leader and reject a foreign crew target', async () => {
  const requests = [];
  const pending = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (path, options) => {requests.push({path, body: JSON.parse(options.body)}); return new Response('{}', {headers: {'Content-Type': 'application/json'}});};
  try {
    const Component = await eventComponent('AssignmentBoard', 'AssignmentBoard', 'job');
    const tree = Component({...shared, run: work => {const result = work(); pending.push(result); return result;}});
    const target = findElement(tree, e => e.props?.['aria-label'] === 'Claim for Alpha');
    assert.ok(target);
    target.props.onDrop({preventDefault() {}, dataTransfer: {getData: () => 'job'}});
    await Promise.all(pending);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].path, '/workforce/tasks/job/dispatch');
    assert.deepEqual(requests[0].body, {action: 'claim', crew_uid: 'Alpha'});
    const Other = await eventComponent('AssignmentBoard', 'AssignmentBoard', 'job');
    const otherTree = Other({...shared, context: {...context, employee_uid: 'flex', led_crew_uids: []}});
    findElement(otherTree, e => e.props?.['aria-label'] === 'Claim for Alpha').props.onDrop({preventDefault() {}, dataTransfer: {getData: () => 'job'}});
    assert.equal(requests.length, 1);
  } finally {globalThis.fetch = previousFetch;}
});

test('roster drop recruits the dragged unassigned worker and blocks an unavailable worker', async () => {
  const requests = [];
  const pending = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (path, options) => {requests.push({path, body: JSON.parse(options.body)}); return new Response('{}', {headers: {'Content-Type': 'application/json'}});};
  try {
    const Component = await eventComponent('CrewBoard', 'CrewBoard');
    const tree = Component({...shared, run: work => {const result = work(); pending.push(result); return result;}});
    const target = findElement(tree, e => e.props?.['aria-label'] === 'Alpha roster drop area');
    target.props.onDrop({preventDefault() {}, dataTransfer: {getData: () => 'flex'}});
    await Promise.all(pending);
    assert.deepEqual(requests, [{path: '/workforce/crews/Alpha/recruit', body: {personnel_uid: 'flex'}}]);
    target.props.onDrop({preventDefault() {}, dataTransfer: {getData: () => 'leave'}});
    assert.equal(requests.length, 1);
  } finally {globalThis.fetch = previousFetch;}
});
