"""Add labeled synthetic workforce examples through the running development API.

Rerunning adds missing examples, without resetting existing demo records or task states.
No topology targets or construction-status changes are created.
"""
from __future__ import annotations

import argparse
import json
from datetime import date, datetime, timedelta, timezone
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


SEED = 'hr-crew-v1-demo'
COMPANY = 'DEMO Workforce - synthetic test data'
ALL_SKILLS = ['patching', 'rack_dressing', 'fiber_installation', 'cable_testing', 'cable_labeling']


class Api:
    def __init__(self, base_url: str):
        self.base = base_url.rstrip('/')

    def call(self, path, method='GET', body=None, user=None, missing_ok=False):
        headers = {'Content-Type': 'application/json'}
        if user:
            headers.update({'X-User-Uid': user, 'X-User-Role': 'viewer'})
        request = Request(self.base + path, method=method, headers=headers,
                          data=None if body is None else json.dumps(body).encode())
        try:
            with urlopen(request, timeout=60) as response:
                return json.load(response)
        except HTTPError as exc:
            if missing_ok and exc.code == 404:
                return None
            detail = exc.read().decode()
            raise RuntimeError(f'{method} {path} returned {exc.code}: {detail}') from exc


def seed(api: Api, project: str, work_date: date):
    scope = '?' + urlencode({'project_uid': project})
    prefix = project.lower() + '-demo-hr-'
    marker = f'[Sample set: {SEED}; project: {project}]'
    current = api.call('/auth/me')
    if current['role'] != 'manager' or not current.get('is_dev_default'):
        raise RuntimeError('This sample loader requires the local default development manager session.')
    context = api.call('/workforce/context' + scope)
    areas = {r['room_id']: r['uid'] for r in context['work_areas']}
    required_areas = ('DH1-1', 'DH1-2', 'DH1-3', 'DH1-4', 'DH1-5')
    if any(name not in areas for name in required_areas):
        raise RuntimeError('Expected LBB01 work areas are missing; no sample data was added.')
    before_employees = api.call('/workforce/employees' + scope)
    before_crews = api.call('/workforce/crews' + scope)
    people = {p['uid']: p for p in before_employees}
    linked = [p for p in before_employees if p.get('user_uid') == current['uid']]
    if linked and linked[0]['uid'] != prefix + 'operator':
        raise RuntimeError('The development account already belongs to another employee; refusing to relink it.')

    specs = [
        ('operator', 'Test Operator (you)', 'Flexible support', 'worker', False, ALL_SKILLS),
        ('maya', 'Maya Chen', 'Fiber', 'lead', True, ['fiber_installation', 'cable_testing', 'rack_dressing']),
        ('luis', 'Luis Ortega', 'Fiber', 'lead', False, ['fiber_installation', 'rack_dressing', 'cable_labeling']),
        ('ava', 'Ava Patel', 'Fiber', 'worker', False, ['fiber_installation', 'fiber_splicing', 'cable_testing']),
        ('jordan', 'Jordan Reed', 'Copper', 'lead', True, ['patching', 'rack_dressing', 'cable_labeling']),
        ('sofia', 'Sofia Nguyen', 'Copper', 'lead', False, ['patching', 'rack_dressing', 'cable_testing']),
        ('noah', 'Noah Brooks', 'Copper', 'worker', False, ['patching', 'rack_dressing', 'cable_labeling']),
        ('morgan', 'Morgan Blake', 'Supervision / QC', 'general_foreman', True, ALL_SKILLS),
        ('casey', 'Casey Park (on leave)', 'Copper', 'worker', False, ['patching', 'cable_labeling']),
    ]
    ids = {key: prefix + key for key, *_ in specs}
    accounts = {key: current['uid'] if key == 'operator' else prefix + 'user-' + key for key, *_ in specs}
    crew_ids = {'fiber': prefix + 'fiber-crew', 'copper': prefix + 'copper-crew'}
    crew_names = {'fiber': 'DEMO - Fiber Crew Alpha', 'copper': 'DEMO - Copper Crew Bravo'}
    definitions = {d['uid']: d for d in context['definitions']}
    combined = 'demo_' + project.lower() + '_patch_and_dress'
    expected_combined = {'uid': combined, 'name': 'DEMO - Patching and rack dressing',
        'responsibilities': ['patching', 'rack_dressing'], 'unit': 'racks',
        'required_skills': ['patching', 'rack_dressing'], 'active': True}
    if combined in definitions and definitions[combined] != expected_combined:
        raise RuntimeError('The reserved demo task definition was modified; refusing to overwrite it.')
    existing_human_ids = {p['employee_uid']: p['uid'] for p in before_employees}
    for index, (key, *_rest) in enumerate(specs, 1):
        human_id = f'DEMO-LBB-{index:03}'
        if human_id in existing_human_ids and existing_human_ids[human_id] != ids[key]:
            raise RuntimeError(f'Employee ID {human_id} already belongs to another record.')
        row = people.get(ids[key])
        if row and (row['company'] != COMPANY or row['employee_uid'] != human_id):
            raise RuntimeError(f'Reserved demo employee ID collision: {ids[key]}')
    crew_map = {c['uid']: c for c in before_crews}
    for key, uid in crew_ids.items():
        if uid in crew_map and crew_map[uid].get('metadata_json', {}).get('demo_seed') != SEED:
            raise RuntimeError(f'Reserved demo crew ID collision: {uid}')
        if any(c['name'] == crew_names[key] and c['uid'] != uid for c in before_crews):
            raise RuntimeError(f'Demo crew name already exists with a different ID: {crew_names[key]}')

    # Validate every reserved task ID before the first write.
    task_specs = [
        ('patch', 'Patch and dress DH1-1 racks', combined, 'DH1-1', [], None, 'available'),
        ('label', 'Label cables in DH1-2', 'cable_label', 'DH1-2', ['cable_labeling'], None, 'available'),
        ('pull', 'Pull fiber in DH1-3', 'cable_pull', 'DH1-3', ['fiber_installation'], None, 'available'),
        ('specialist', 'Skill check - fiber splicing', 'cable_rework', 'DH1-4', ['fiber_splicing'], None, 'available'),
        ('assigned', 'Prepare patch leads - assigned to you', 'cable_termination', 'DH1-1', ['patching'], 'operator', 'assigned'),
        ('started', 'Verify cabinet labels - in progress for you', 'inspection', 'DH1-2', ['cable_labeling'], 'operator', 'in_progress'),
        ('submitted-fiber', 'Review fiber test evidence', 'cable_test', 'DH1-3', ['cable_testing'], 'ava', 'submitted'),
        ('submitted-copper', 'Review rack dressing finish', combined, 'DH1-2', [], 'noah', 'submitted'),
        ('rework', 'Rework cable labels - returned by supervisor', 'cable_label', 'DH1-1', ['cable_labeling'], 'luis', 'denied'),
        ('approved', 'Completed fiber inspection', 'inspection', 'DH1-4', ['fiber_installation'], 'maya', 'approved'),
        ('released', 'Released support task - available again', 'cable_dress', 'DH1-5', ['rack_dressing'], 'luis', 'released'),
        ('draft', 'Cable walkdown - unpublished supervisor draft', 'inspection', 'DH1-5', [], None, 'draft'),
        ('crew-fiber-test', 'Crew claim - test DH1-1 fiber runs', 'cable_test', 'DH1-1', ['cable_testing'], None, 'available'),
        ('crew-patch', 'Crew claim - patch and dress DH1-2', combined, 'DH1-2', [], None, 'available'),
        ('either-label', 'Flexible claim - label DH1-3 racks', 'cable_label', 'DH1-3', ['cable_labeling'], None, 'available'),
        ('either-dress', 'Flexible claim - dress DH1-1 racks', 'cable_dress', 'DH1-1', ['rack_dressing'], None, 'available'),
        ('crew-inspect', 'Crew claim - inspect DH1-4 testing work', 'inspection', 'DH1-4', ['cable_testing'], None, 'available'),
        ('either-pull', 'Flexible claim - support DH1-3 fiber pull', 'cable_pull', 'DH1-3', ['fiber_installation'], None, 'available'),
    ]
    claim_modes = {key: 'crew' if key.startswith('crew-') else 'either' for key, *_ in task_specs
                   if key.startswith(('crew-', 'either-'))}
    existing_tasks = {}
    for key in [t[0] for t in task_specs] + ['crew-fiber-work', 'crew-copper-work']:
        row = api.call('/tasks/' + prefix + key, missing_ok=True)
        if row:
            task = row['task']
            if task['project_uid'] != project or marker not in task['description']:
                raise RuntimeError('Reserved demo task ID collision: ' + task['uid'])
            existing_tasks[key] = task

    created = {'employees': 0, 'crews': 0, 'flexible_tasks': 0, 'crew_work_orders': 0,
               'shifts': 0, 'deployments': 0, 'production_entries': 0, 'attendance_entries': 0}
    created_people = set()
    for index, (key, name, trade, role, dispatch, skills) in enumerate(specs, 1):
        if ids[key] in people:
            continue
        if key != 'operator':
            account = api.call('/auth/users')
            if any(a['uid'] == accounts[key] for a in account):
                raise RuntimeError('Reserved demo account already exists without its demo employee: ' + accounts[key])
            api.call('/auth/users/' + accounts[key], 'PATCH', {'role': 'viewer'})
        api.call('/personnel', 'POST', {'uid': ids[key], 'project_uid': project,
            'employee_uid': f'DEMO-LBB-{index:03}', 'display_name': 'DEMO - ' + name,
            'user_uid': accounts[key], 'email': key + '@example.invalid',
            'phone': f'+1-202-555-{100 + index:04}', 'company': COMPANY, 'trade': trade,
            'metadata_json': {'demo_seed': SEED, 'synthetic': True}})
        api.call('/workforce/employees/' + ids[key], 'PATCH', {'skills': skills,
            'operational_role': role, 'can_dispatch': dispatch,
            'qualifications': [{'name': 'DEMO training certificate', 'issuer': 'Synthetic example',
                                'certificate_id': f'DEMO-CERT-{index:03}', 'expires_on': '2027-10-29'}],
            'dossier': {'notes': marker + ' Fictional person for workflow testing. No real personnel information.'}})
        created['employees'] += 1
        created_people.add(key)
    if combined not in definitions:
        api.call('/workforce/task-definitions/' + combined, 'PUT', expected_combined)

    created_crews = set()
    for key, leader, assistant, member, crew_type in [
        ('fiber', 'maya', 'luis', 'ava', 'Fiber installation'),
        ('copper', 'jordan', 'sofia', 'noah', 'Patching and dressing'),
    ]:
        if crew_ids[key] in crew_map:
            continue
        api.call('/crews', 'POST', {'uid': crew_ids[key], 'project_uid': project,
            'name': crew_names[key], 'crew_type': crew_type, 'leader_personnel_uid': ids[leader],
            'metadata_json': {'demo_seed': SEED, 'synthetic': True}})
        for person, role in [(assistant, 'assistant_lead'), (member, 'member')]:
            api.call(f'/workforce/crews/{crew_ids[key]}/members/{ids[person]}', 'PUT', {'role': role})
        if key == 'fiber':
            # Two real roster transitions provide a visible leadership history.
            api.call(f'/workforce/crews/{crew_ids[key]}/members/{ids[assistant]}', 'PUT', {'role': 'lead'})
            api.call(f'/workforce/crews/{crew_ids[key]}/members/{ids[leader]}', 'PUT', {'role': 'lead'})
        created['crews'] += 1
        created_crews.add(key)
    if 'casey' in created_people:
        api.call(f'/workforce/crews/{crew_ids["copper"]}/members/{ids["casey"]}', 'PUT', {'role': 'member'})
        api.call(f'/workforce/crews/{crew_ids["copper"]}/members/{ids["casey"]}', 'PUT', {'role': 'member', 'active': False})
        api.call('/workforce/employees/' + ids['casey'], 'PATCH', {'employment_status': 'leave'})

    shifts = {s['name']: s for s in context['shifts']}
    for name, start, end in [('DEMO - Day shift', '07:00', '15:30'), ('DEMO - Night shift', '19:00', '03:30')]:
        if name not in shifts:
            shifts[name] = api.call('/workforce/shifts' + scope, 'POST',
                {'name': name, 'start_time': start, 'end_time': end, 'timezone': 'America/Chicago'})
            created['shifts'] += 1
    at = datetime.now(timezone.utc)
    deployments = api.call('/workforce/deployments' + scope)
    for key, crew, person, area, shift, duration in [
        ('fiber', crew_ids['fiber'], None, areas['DH1-1'], shifts['DEMO - Day shift']['uid'], 7 * 24),
        ('copper', crew_ids['copper'], None, areas['DH1-2'], shifts['DEMO - Night shift']['uid'], 7 * 24),
        ('flex', None, ids['operator'], areas['DH1-3'], None, 8),
    ]:
        note = marker + ' deployment:' + key
        if not any(d['note'] == note for d in deployments):
            api.call('/workforce/deployments' + scope, 'POST', {'crew_uid': crew, 'personnel_uid': person,
                'work_area_uid': area, 'shift_uid': shift, 'effective_at': at.isoformat(),
                'ended_at': (at + timedelta(hours=duration)).isoformat(), 'note': note})
            created['deployments'] += 1

    for key, crew, definition, area in [
        ('crew-fiber-work', crew_ids['fiber'], 'cable_test', areas['DH1-1']),
        ('crew-copper-work', crew_ids['copper'], combined, areas['DH1-2']),
    ]:
        if key not in existing_tasks:
            api.call('/tasks', 'POST', {'uid': prefix + key, 'project_uid': project,
                'title': 'DEMO - ' + ('Fiber crew testing work order' if key == 'crew-fiber-work' else 'Copper crew patching work order'),
                'description': marker + ' Crew participation example; no topology targets.',
                'task_type': definition, 'assigned_crew_uid': crew, 'work_area_uid': area})
            api.call('/tasks/' + prefix + key + '/status', 'PATCH', {'status': 'in_progress'})
            created['crew_work_orders'] += 1

    for key, title, definition, area, skills, claimant, state in task_specs:
        if key in existing_tasks:
            continue
        task_uid = prefix + key
        api.call('/tasks', 'POST', {'uid': task_uid, 'project_uid': project, 'title': 'DEMO - ' + title,
            'description': marker + ' Synthetic work for HR/dispatch testing. No live cables or devices are linked.',
            'task_type': definition, 'work_area_uid': areas[area], 'is_flexible': True,
            'claim_mode': claim_modes.get(key, 'individual'),
            'shift_uid': shifts['DEMO - Night shift']['uid'] if key == 'crew-patch' else shifts['DEMO - Day shift']['uid'] if key in claim_modes else None,
            'required_skills': skills, 'priority': 'high' if state in {'submitted', 'denied'} else 'normal'})
        path = '/workforce/tasks/' + task_uid + '/dispatch'
        if state != 'draft':
            api.call(path, 'POST', {'action': 'publish'})
        if claimant:
            api.call(path, 'POST', {'action': 'claim'}, user=accounts[claimant])
            if state not in {'assigned'}:
                api.call(path, 'POST', {'action': 'start'}, user=accounts[claimant])
            if state in {'submitted', 'approved', 'denied'}:
                api.call(path, 'POST', {'action': 'complete', 'note': 'DEMO completed work; ready for supervisor review.'}, user=accounts[claimant])
            if state == 'released':
                api.call(path, 'POST', {'action': 'release', 'note': 'DEMO shift handover; task returned to the pool.'}, user=accounts[claimant])
            if state in {'approved', 'denied'}:
                api.call(path, 'POST', {'action': 'verify' if state == 'approved' else 'reject',
                    'note': 'DEMO accepted example.' if state == 'approved' else 'DEMO rework: correct the labels before resubmitting.'}, user=accounts['morgan'])
        created['flexible_tasks'] += 1

    production = api.call('/workforce/production' + scope)
    for key, crew, definition, area, quantity, hours, accepted, reporter, work_order in [
        ('fiber-accepted', crew_ids['fiber'], 'cable_test', areas['DH1-1'], 30, 16, 26, 'maya', 'crew-fiber-work'),
        ('fiber-pending', crew_ids['fiber'], 'cable_test', areas['DH1-1'], 12, 8, None, 'maya', 'crew-fiber-work'),
        ('copper-accepted', crew_ids['copper'], combined, areas['DH1-2'], 40, 20, 38, 'jordan', 'crew-copper-work'),
        ('copper-pending', crew_ids['copper'], combined, areas['DH1-2'], 8, 4, None, 'jordan', 'crew-copper-work'),
    ]:
        note = marker + ' production:' + key
        if any(p['note'] == note for p in production):
            continue
        entry = api.call('/workforce/production' + scope, 'POST', {'crew_uid': crew, 'task_type': definition,
            'task_uid': prefix + work_order, 'work_area_uid': area, 'work_date': work_date.isoformat(),
            'reported_quantity': quantity, 'labor_hours': hours, 'note': note}, user=accounts[reporter])
        if accepted is not None:
            api.call('/workforce/production/' + entry['uid'] + '/qc', 'POST',
                {'accepted_quantity': accepted, 'note': 'DEMO QC acceptance; original reported output retained.'}, user=accounts['morgan'])
        created['production_entries'] += 1

    for person in ['maya', 'luis', 'ava', 'jordan', 'sofia', 'noah', 'operator']:
        history = api.call('/workforce/employees/' + ids[person] + '/history')
        hours = 4 if person == 'operator' else 8
        crew = crew_ids['fiber'] if person in {'maya', 'luis', 'ava'} else crew_ids['copper'] if person != 'operator' else None
        task_uid = prefix + 'started' if person == 'operator' else None
        if any(a['work_date'] == work_date.isoformat() and a['verified_by'] == accounts['morgan']
               and a['task_uid'] == task_uid for a in history['attendance']):
            continue
        api.call('/workforce/attendance' + scope, 'POST', {'personnel_uid': ids[person], 'crew_uid': crew,
            'task_uid': task_uid, 'work_area_uid': areas['DH1-1'] if person in {'maya', 'luis', 'ava'} else areas['DH1-2'],
            'work_date': work_date.isoformat(), 'labor_hours': hours}, user=accounts['morgan'])
        created['attendance_entries'] += 1

    after_employees = api.call('/workforce/employees' + scope)
    after_crews = api.call('/workforce/crews' + scope)
    pool = api.call('/workforce/task-pool' + scope)
    assert {p['uid'] for p in before_employees}.issubset({p['uid'] for p in after_employees})
    assert {c['uid'] for c in before_crews}.issubset({c['uid'] for c in after_crews})
    demo_tasks = [t for t in pool if t['uid'].startswith(prefix)]
    assert all(not t['entities'] and not t['target_payload'] and t['applied_at'] is None for t in demo_tasks)
    states = {}
    for task in demo_tasks:
        label = 'available' if task['status'] == 'draft' and task['published_at'] else task['status']
        states[label] = states.get(label, 0) + 1
    return {'project_uid': project, 'sample_set': SEED, 'created': created,
        'demo_employees': sum(p['uid'] in ids.values() for p in after_employees),
        'demo_crews': sum(c['uid'] in crew_ids.values() for c in after_crews),
        'demo_flexible_task_states': states, 'current_session_employee': ids['operator'],
        'existing_employee_records_retained': len(before_employees), 'topology_targets': 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://127.0.0.1:8000')
    parser.add_argument('--project', choices=['LBB01'], default='LBB01')
    parser.add_argument('--date', type=date.fromisoformat, default=date(2026, 10, 29))
    args = parser.parse_args()
    print(json.dumps(seed(Api(args.base_url), args.project, args.date), indent=2))


if __name__ == '__main__':
    main()
