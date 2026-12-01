import {useState} from 'react';
import {request, type Context} from './api';
import {WORKER_DRAG, crewView, filterCrews, unassignedWorkers} from './board';
import {CrewCard} from './CrewCard';
import {type Shared, AreaOptions, EmployeeOptions, Field, form, value} from './ui';

export function CrewFilters({context, workTypes, area, shift, work, rank, onArea, onShift, onWork, onRank}: {
  context: Context; workTypes: {uid: string; name: string}[]; area: string; shift: string; work: string; rank: string;
  onArea: (v: string) => void; onShift: (v: string) => void; onWork: (v: string) => void; onRank: (v: string) => void;
}) {
  return <div className="wf-board-filters">
    <Field label="Location"><select value={area} onChange={e => onArea(e.target.value)}><option value="">All locations</option><AreaOptions context={context} /></select></Field>
    <Field label="Shift"><select value={shift} onChange={e => onShift(e.target.value)}><option value="">All shifts</option>{context.shifts.map(s => <option key={s.uid} value={s.uid}>{s.name}</option>)}</select></Field>
    <Field label="Work type"><select value={work} onChange={e => onWork(e.target.value)}><option value="">All work types</option>{workTypes.map(t => <option key={t.uid} value={t.uid}>{t.name}</option>)}</select></Field>
    <Field label="Arrange cards"><select value={rank} onChange={e => onRank(e.target.value)}><option value="fit">Availability / fit</option><option value="load">Fewest open jobs</option><option value="name">Crew name</option></select></Field>
  </div>;
}

export function CrewBoard({context, employees, crews, tasks, deployments, run, busy, project}: Shared & {project: string}) {
  const [area, setArea] = useState('');
  const [shift, setShift] = useState('');
  const [work, setWork] = useState('');
  const [rank, setRank] = useState('fit');
  const [selectedWorker, setSelectedWorker] = useState('');
  const [over, setOver] = useState('');
  const views = crews.map(c => crewView(c, tasks, deployments, employees));
  const shown = filterCrews(views, {area, shift, work}, null, rank);
  const workers = unassignedWorkers(employees, crews);
  const workTypes = [...context.definitions.map(d => ({uid: d.uid, name: d.name})), ...[...new Set(crews.map(c => c.crew_type).filter(Boolean))].map(t => ({uid: t, name: t}))];
  const selected = workers.find(w => w.uid === selectedWorker);
  function recruit(crew: string, employee: string) {
    const person = workers.find(p => p.uid === employee);
    if (!context.can_manage_hr || busy || !person?.active || person.employment_status !== 'active') return;
    void run(() => request(`/workforce/crews/${crew}/recruit`, 'POST', {personnel_uid: employee}));
  }
  return <>
    <div className="wf-section-intro"><div><h2>Crews</h2><p>Define teams, keep their rosters current, and see where they are working.</p></div>
      <div className="wf-color-key"><span><i className="wf-dot tone-available" /> Available</span><span><i className="wf-dot tone-busy" /> Active work</span><span><i className="wf-dot tone-unavailable" /> Unavailable</span></div></div>
    <CrewFilters context={context} workTypes={workTypes} area={area} shift={shift} work={work} rank={rank} onArea={setArea} onShift={setShift} onWork={setWork} onRank={setRank} />
    {context.can_manage_hr && <details className="wf-panel wf-create-crew"><summary>Define a new crew</summary><form className="wf-form wf-inline-form" onSubmit={event => {
      const data = form(event); void run(() => request('/crews', 'POST', {project_uid: project, name: value(data, 'name'), crew_type: value(data, 'type'), leader_personnel_uid: value(data, 'leader')}));
    }}><Field label="Crew name"><input name="name" required /></Field><Field label="Work type / trade"><input name="type" required /></Field>
      <Field label="Leader"><select required name="leader"><option value="">Choose leader</option><EmployeeOptions employees={employees} /></select></Field><button>Create crew</button></form></details>}
    <div className="wf-roster-board"><div className="wf-crew-grid">
      {shown.map(view => <section key={view.crew.uid} aria-label={`${view.crew.name} roster drop area`}
        className={`wf-crew-drop ${over === view.crew.uid ? 'is-drag-over' : ''}`}
        onDragOver={e => {if (context.can_manage_hr && view.crew.active && !busy && e.dataTransfer.types.includes(WORKER_DRAG)) {e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(view.crew.uid);}}}
        onDragLeave={() => setOver('')} onDrop={e => {e.preventDefault(); setOver(''); recruit(view.crew.uid, e.dataTransfer.getData(WORKER_DRAG));}}>
        <CrewCard view={view} context={context}>
          {context.can_manage_hr && selected?.active && <button className="wf-primary wf-full" disabled={!view.crew.active} onClick={() => recruit(view.crew.uid, selected.uid)}>Add {selected.display_name}</button>}
          {context.can_manage_hr && <p className="wf-drop-hint">Drop an unassigned worker here</p>}
          <details><summary>Roster · {view.memberCount} members</summary>
            {view.crew.members.filter(m => m.active).map(m => <div className="wf-roster" key={m.personnel_uid}><span><strong>{m.personnel.display_name}</strong><small>{m.role_in_crew.replaceAll('_', ' ')}</small></span>
              {context.can_manage_hr && <button disabled={m.role_in_crew === 'lead'} onClick={() => void run(() => request(`/workforce/crews/${view.crew.uid}/members/${m.personnel_uid}`, 'PUT', {role: m.role_in_crew, active: false}))}>Remove</button>}</div>)}
            {context.can_manage_hr && <form className="wf-form" onSubmit={event => {const data = form(event); void run(() => request(`/workforce/crews/${view.crew.uid}/members/${value(data, 'employee')}`, 'PUT', {role: value(data, 'role'), active: true}));}}>
              <Field label="Employee"><select name="employee" required><option value="">Choose employee</option><EmployeeOptions employees={employees} /></select></Field>
              <Field label="Crew role"><select name="role"><option value="member">Member</option><option value="assistant_lead">Assistant leader</option><option value="lead">Leader · replaces current leader</option></select></Field><button>Save role / membership</button></form>}
          </details>
          {(context.can_manage_hr || context.led_crew_uids.includes(view.crew.uid)) && <details><summary>Availability</summary><form className="wf-form" onSubmit={event => {const data = form(event); void run(() => request(`/workforce/crews/${view.crew.uid}/availability`, 'PATCH', {availability: value(data, 'availability'), reason: value(data, 'reason')}));}}>
            <Field label="Crew availability"><select name="availability" defaultValue={String(view.crew.metadata_json?.availability ?? 'available')}><option value="available">Available for work</option><option value="unavailable">Unavailable · leave / vacation / other</option></select></Field>
            <Field label="Reason"><input name="reason" defaultValue={String(view.crew.metadata_json?.availability_note ?? '')} /></Field><button>Update availability</button></form></details>}
        </CrewCard>
      </section>)}
      {!shown.length && <div className="wf-empty">No crews match these filters.</div>}
    </div><aside className="wf-worker-rail wf-panel"><div className="wf-rail-title"><h3>Unassigned workers</h3><b>{workers.length}</b></div>
      <p className="wf-muted">{context.can_manage_hr ? 'Drag a worker onto a crew. On a phone, select a worker and use the Add button on a crew card.' : 'Workers without a current crew. Roster changes are managed by HR.'}</p>
      {workers.map(person => <button key={person.uid} type="button" className={`wf-worker-row ${selectedWorker === person.uid ? 'is-selected' : ''} ${person.active ? '' : 'is-unavailable'}`}
        draggable={context.can_manage_hr && person.active && !busy} disabled={!context.can_manage_hr || !person.active}
        onDragStart={e => {e.dataTransfer.setData(WORKER_DRAG, person.uid); e.dataTransfer.effectAllowed = 'move'; setSelectedWorker(person.uid);}}
        onClick={() => setSelectedWorker(selectedWorker === person.uid ? '' : person.uid)}>
        <span className="wf-avatar">{person.display_name.replace('DEMO - ', '').split(' ').slice(0, 2).map(n => n[0]).join('')}</span>
        <span><strong>{person.display_name}</strong><small>{person.trade || 'Trade not set'}</small><small>{person.active ? person.skills.join(', ') || 'Skills not recorded' : person.employment_status}</small></span>
      </button>)}
      {!workers.length && <p>Every employee is assigned to a crew.</p>}
    </aside></div>
  </>;
}
