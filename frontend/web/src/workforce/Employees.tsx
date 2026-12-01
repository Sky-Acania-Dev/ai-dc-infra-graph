import {useEffect, useState} from 'react';
import type {AuthUser} from '../types';
import {request, type Employee, type History} from './api';
import {type Shared, Field, form, value, split, dateTime, decimal} from './ui';

export function Employees(props: Shared & { user: AuthUser | null; project: string }) {
  const { context, employees, run, user, project } = props;
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const employee = employees.find(e => e.uid === selected);
  return <div className="wf-columns"><section className="wf-panel"><h3>Employee directory</h3>
    <Field label="Find an employee"><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Name or employee ID" /></Field>
    <div className="wf-directory">{employees.filter(e => `${e.display_name} ${e.employee_uid}`.toLowerCase().includes(query.toLowerCase())).map(e =>
      <button key={e.uid} className={`wf-person ${selected === e.uid ? 'is-selected' : ''}`} onClick={() => setSelected(e.uid)}>
        <strong>{e.display_name}</strong><span>{e.employee_uid} · {e.trade || 'Trade unset'} · {e.employment_status}</span></button>)}</div>
    {context.can_manage_hr && <details><summary>Add employee</summary><form className="wf-form" onSubmit={event => {
      const data = form(event); void run(() => request('/personnel', 'POST', { project_uid: project,
        employee_uid: value(data, 'employee_uid'), display_name: value(data, 'name'), company: value(data, 'company'), trade: value(data, 'trade') }));
    }}><Field label="Employee ID"><input required name="employee_uid" /></Field><Field label="Full name"><input required name="name" /></Field>
      <Field label="Company"><input name="company" /></Field><Field label="Trade"><input name="trade" /></Field><button>Add employee</button></form></details>}
    {context.can_manage_hr && <details><summary>Provision a user account</summary><p>Link this account ID in the employee dossier. Sign-in is handled by the authenticated proxy.</p>
      <form className="wf-form" onSubmit={event => { const data = form(event); void run(() => request(`/auth/users/${encodeURIComponent(value(data, 'uid'))}`, 'PATCH', { role: value(data, 'role') })); }}>
        <Field label="Account ID"><input required name="uid" /></Field><Field label="Application role"><select name="role"><option value="viewer">Worker (viewer)</option><option value="editor">Editor</option><option value="manager">Manager / HR</option></select></Field><button>Save account</button></form></details>}
  </section><section className="wf-panel">{employee ? <EmployeeDossier key={employee.uid} employee={employee} {...props} canReadHistory={context.can_manage_hr || employee.user_uid === user?.uid} /> : <p>Select an employee to view their dossier.</p>}</section></div>;
}

function EmployeeDossier({ employee, context, run, canReadHistory, crews }: Shared & { employee: Employee; canReadHistory: boolean }) {
  const [history, setHistory] = useState<History | null>(null);
  const [historyError, setHistoryError] = useState('');
  useEffect(() => {
    let live = true;
    if (canReadHistory) request<History>(`/workforce/employees/${employee.uid}/history`).then(h => { if (live) setHistory(h); })
      .catch(e => { if (live) setHistoryError(e.message); });
    return () => { live = false; };
  }, [employee, canReadHistory]);
  const crewName = (uid: string) => crews.find(c => c.uid === uid)?.name ?? uid;
  return <><h3>{employee.display_name}</h3><p className="wf-muted">{employee.employee_uid} · UUID <code>{employee.employee_uuid}</code></p>
    {context.can_manage_hr ? <form className="wf-form" onSubmit={event => {
      const data = form(event); void run(() => request(`/workforce/employees/${employee.uid}`, 'PATCH', {
        display_name: value(data, 'name'), email: value(data, 'email') || null, phone: value(data, 'phone') || null,
        project_uid: value(data, 'project'),
        trade: value(data, 'trade'), company: value(data, 'company'), employment_status: value(data, 'status'),
        skills: split(data.get('skills')), qualifications: JSON.parse(value(data, 'qualifications') || '[]'),
        dossier: { ...employee.dossier, notes: value(data, 'notes') }, operational_role: value(data, 'role'), can_dispatch: data.has('dispatch'),
        user_uid: value(data, 'user_uid') || null,
      }));
    }}><Field label="Full name"><input name="name" required defaultValue={employee.display_name} /></Field>
      <div className="wf-form-grid"><Field label="Email · private"><input type="email" name="email" defaultValue={employee.email ?? ''} /></Field><Field label="Phone · private"><input name="phone" defaultValue={employee.phone ?? ''} /></Field>
      <Field label="Trade"><input name="trade" defaultValue={employee.trade} /></Field><Field label="Company"><input name="company" defaultValue={employee.company} /></Field>
      <Field label="Employment status"><select name="status" defaultValue={employee.employment_status}>{['active','leave','inactive','terminated'].map(s => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Responsibility"><select name="role" defaultValue={employee.operational_role}>{['worker','lead','general_foreman','site_manager'].map(s => <option key={s}>{s}</option>)}</select></Field></div>
      <label><input name="dispatch" type="checkbox" defaultChecked={employee.can_dispatch} /> Authorize Lead to publish and manage tasks</label>
      <Field label="Linked account ID"><input name="user_uid" defaultValue={employee.user_uid ?? ''} /></Field>
      <Field label="Current project · changing projects preserves identity and history"><select name="project" defaultValue={employee.project_uid}>{context.projects.map(p => <option key={p.uid} value={p.uid}>{p.name}</option>)}</select></Field>
      <Field label="Skills · comma separated"><input name="skills" defaultValue={employee.skills.join(', ')} /></Field>
      <Field label={'Qualifications · JSON array, e.g. [{"name":"Fiber certification"}]'}><textarea name="qualifications" defaultValue={JSON.stringify(employee.qualifications ?? [], null, 2)} /></Field>
      <Field label="Personnel notes · HR only"><textarea name="notes" defaultValue={String(employee.dossier?.notes ?? '')} /></Field><button>Save dossier</button></form> :
      <dl className="wf-facts"><dt>Trade</dt><dd>{employee.trade || '—'}</dd><dt>Skills</dt><dd>{employee.skills.join(', ') || 'None documented'}</dd>
        <dt>Status</dt><dd>{employee.employment_status}</dd>{employee.email !== undefined && <><dt>Contact</dt><dd>{employee.email} {employee.phone}</dd><dt>Qualifications</dt><dd>{JSON.stringify(employee.qualifications)}</dd></>}</dl>}
    {historyError && <p role="alert">{historyError}</p>}
    {history && <div className="wf-history"><h3>Work history · {history.project_uid}</h3><p><strong>{decimal(history.documented_labor_hours)} documented labor-hours</strong></p>
      <h4>Project experience</h4>{history.project_experience.map(p => <p key={p.project_uid}>{p.project_name} · {decimal(p.documented_labor_hours)} documented h</p>)}
      <p>Task experience: {history.task_types.join(', ') || 'No task records yet'}.</p><p className="wf-muted">Crew participation records do not establish individual output. Approved individual tasks confirm completion; output quantities remain crew records.</p>
      <h4>Membership & leadership</h4>{history.memberships.map(m => <p key={m.uid}>{crewName(m.crew_uid)} · {m.role_in_crew}<br /><small>{dateTime(m.effective_at)} → {dateTime(m.ended_at)}</small></p>)}
      <h4>Project deployments</h4>{history.deployments.map((d, i) => <p key={`${d.uid}-${i}`}>{d.work_area_uid} · {d.participation}<br /><small>{dateTime(d.effective_at)} → {dateTime(d.ended_at)}</small></p>)}
      <h4>Individual task records</h4>{history.individual_tasks.map(t => <p key={t.uid}>{t.title} · {t.status}{t.verified ? ' · supervisor verified' : ''}</p>)}
      <h4>Crew participation</h4>{history.crew_tasks.map(t => <p key={t.uid}>{t.title} · {t.task_type} · {t.status}</p>)}
      <h4>Verified attendance</h4>{history.attendance.map(a => <p key={a.uid}>{a.work_date} · {decimal(a.labor_hours)} h · verified by {a.verified_by}</p>)}
      <details><summary>Employment assignments</summary>{history.employment.map(e => <p key={e.uid}>{dateTime(e.effective_at)} · {JSON.stringify(e.snapshot)}</p>)}</details>
    </div>}
  </>;
}

