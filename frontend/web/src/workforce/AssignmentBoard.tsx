import {useState} from 'react';
import {request, type Task, type TaskEvent} from './api';
import {JOB_DRAG, crewFit, crewView, individualFit, individualWork, isOpen, ownsTask, unassignedWorkers} from './board';
import {CrewCard} from './CrewCard';
import {PlanningSettings} from './PlanningSettings';
import {type Shared, AreaOptions, Field, areaName, dateTime, displayNote, form, shiftName, split, typeName, value} from './ui';

export function AssignmentBoard(props: Shared & {project: string}) {
  const {context, employees, crews, tasks, deployments, busy, run, project} = props;
  const [selectedUid, setSelectedUid] = useState('');
  const [section, setSection] = useState('available');
  const [area, setArea] = useState('');
  const [shift, setShift] = useState('');
  const [work, setWork] = useState('');
  const [search, setSearch] = useState('');
  const [over, setOver] = useState('');
  const [rank, setRank] = useState('fit');
  const selected = tasks.find(t => t.uid === selectedUid) ?? null;
  const available = (t: Task) => t.is_flexible && t.status === 'draft' && Boolean(t.published_at) && !t.assigned_crew_uid && !t.assigned_personnel_uid;
  const shown = tasks.filter(t => section === 'available' ? available(t) : section === 'mine' ? ownsTask(t, context) && isOpen(t)
    : section === 'review' ? t.status === 'submitted' : section === 'drafts' ? t.is_flexible && t.status === 'draft' && !t.published_at : !isOpen(t))
    .filter(t => (!area || t.work_area_uid === area) && (!shift || !t.shift_uid || t.shift_uid === shift) && (!work || t.task_type === work)
      && `${t.title} ${t.description}`.toLowerCase().includes(search.toLowerCase()));
  const views = crews.map(c => crewView(c, tasks, deployments, employees)).sort((a, b) => rank === 'name' ? a.crew.name.localeCompare(b.crew.name)
    : rank === 'load' ? a.work.length - b.work.length || a.crew.name.localeCompare(b.crew.name)
    : crewFit(b, selected).score - crewFit(a, selected).score || a.crew.name.localeCompare(b.crew.name));
  const workers = unassignedWorkers(employees, crews);
  const me = employees.find(p => p.uid === context.employee_uid);
  if (me && !workers.some(p => p.uid === me.uid)) workers.unshift(me);
  workers.sort((a, b) => individualFit(b, tasks, selected, deployments).score - individualFit(a, tasks, selected, deployments).score || a.display_name.localeCompare(b.display_name));
  const canClaim = Boolean(selected && available(selected));
  function selectJob(uid: string) {
    setSelectedUid(uid);
    if (window.matchMedia('(max-width: 900px)').matches) document.getElementById('wf-claim-subjects')?.scrollIntoView({behavior: 'smooth', block: 'start'});
  }
  function claim(jobUid: string, crewUid?: string) {
    const job = tasks.find(t => t.uid === jobUid);
    if (!job || !available(job) || busy) return;
    if (crewUid ? !context.led_crew_uids.includes(crewUid) : !context.employee_uid) return;
    void run(async () => {
      await request(`/workforce/tasks/${jobUid}/dispatch`, 'POST', {action: 'claim', crew_uid: crewUid ?? null});
      setSelectedUid(''); setSection('mine');
    });
  }
  return <>
    <div className="wf-section-intro"><div><h2>Assignments</h2><p>Choose a flexible job, compare the fit, and claim it for your crew or for yourself.</p></div>
      <div className="wf-board-stats"><span><b>{tasks.filter(available).length}</b> available jobs</span><span><b>{context.led_crew_uids.length}</b> crews you lead</span></div></div>
    {context.can_dispatch && <details className="wf-panel wf-publish"><summary>Publish flexible work</summary><form className="wf-form" onSubmit={event => {
      const data = form(event); const publish = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'draft';
      void run(async () => {const job = await request<Task>('/tasks', 'POST', {project_uid: project, is_flexible: true,
        title: value(data, 'title'), description: value(data, 'description'), task_type: value(data, 'type'),
        work_area_uid: value(data, 'area'), shift_uid: value(data, 'shift') || null, claim_mode: value(data, 'audience'),
        priority: value(data, 'priority'), required_skills: split(data.get('skills'))});
        if (publish) await request(`/workforce/tasks/${job.uid}/dispatch`, 'POST', {action: 'publish'});
      });
    }}><div className="wf-form-grid"><Field label="Job title"><input name="title" required /></Field><Field label="Work type"><select required name="type">{context.definitions.filter(d => d.active).map(d => <option key={d.uid} value={d.uid}>{d.name}</option>)}</select></Field>
      <Field label="Location"><select name="area" required><AreaOptions context={context} /></select></Field><Field label="Shift"><select name="shift"><option value="">Flexible shift</option>{context.shifts.map(s => <option key={s.uid} value={s.uid}>{s.name}</option>)}</select></Field>
      <Field label="Who may claim"><select name="audience" defaultValue="either"><option value="either">A crew or an individual worker</option><option value="crew">Crew leaders · on behalf of a crew</option><option value="individual">Individual workers</option></select></Field>
      <Field label="Priority"><select name="priority">{['normal', 'high', 'urgent', 'low'].map(p => <option key={p}>{p}</option>)}</select></Field></div>
      <Field label="Work instructions"><textarea name="description" /></Field><Field label="Additional required skills · comma separated"><input name="skills" /></Field>
      <div className="wf-actions"><button className="wf-primary" type="submit" value="publish">Publish job</button><button type="submit" value="draft">Save draft</button></div>
    </form></details>}
    <div className="wf-assignment-layout"><section className="wf-jobs-panel wf-panel" aria-label="Flexible work queue">
      <div className="wf-panel-heading"><h3>Flexible work</h3><span className="wf-count">{shown.length}</span></div>
      <div className="wf-job-tabs" role="group" aria-label="Work queue filter">{[
        ['available', 'Available'], ['mine', 'My crew / me'], ...(context.can_dispatch ? [['review', 'To verify'], ['drafts', 'Drafts']] : []), ['history', 'History']
      ].map(([key, label]) => <button key={key} className={section === key ? 'is-active' : ''} onClick={() => {setSection(key); setSelectedUid('');}}>{label}</button>)}</div>
      <div className="wf-queue-filters"><Field label="Search jobs"><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Title or instructions" /></Field>
        <Field label="Location"><select value={area} onChange={e => setArea(e.target.value)}><option value="">All locations</option><AreaOptions context={context} /></select></Field>
        <Field label="Shift"><select value={shift} onChange={e => setShift(e.target.value)}><option value="">All shifts</option>{context.shifts.map(s => <option key={s.uid} value={s.uid}>{s.name}</option>)}</select></Field>
        <Field label="Work type"><select value={work} onChange={e => setWork(e.target.value)}><option value="">All work types</option>{context.definitions.map(d => <option key={d.uid} value={d.uid}>{d.name}</option>)}</select></Field></div>
      <p className="wf-muted">{section === 'available' ? 'Drag a job onto your own crew or individual card. Selecting a job ranks suitable crews first. Only its leader may claim for a crew.' : 'Work orders use server timestamps and retain their event history.'}</p>
      <div className="wf-job-list">{shown.map(job => <JobCard key={job.uid} job={job} selected={selectedUid === job.uid} available={available(job)} onSelect={selectJob} {...props} />)}</div>
      {!shown.length && <div className="wf-empty">No jobs match this view. {context.can_dispatch && section === 'available' ? 'Publish flexible work to make it available for claiming.' : ''}</div>}
    </section><aside className="wf-claim-rail" id="wf-claim-subjects" aria-label="Crews and individual workers">
      <div className="wf-claim-rail-header"><h3>{selected ? 'Fit for this job' : 'Crews & flexible workers'}</h3><p>{selected ? selected.title : 'Select a job to compare skills, shift, location and availability.'}</p>
        <Field label="Rank cards"><select value={rank} onChange={e => setRank(e.target.value)}><option value="fit">Best fit / availability</option><option value="load">Fewest open jobs</option><option value="name">Crew name</option></select></Field>
        <div className="wf-color-key"><span><i className="wf-dot tone-available" /> Available</span><span><i className="wf-dot tone-busy" /> Active work</span><span><i className="wf-dot tone-unavailable" /> Unavailable</span></div></div>
      <h4 className="wf-rail-section">Crews · {views.length}</h4>
      {views.map((view, index) => {
        const mine = context.led_crew_uids.includes(view.crew.uid);
        const fit = crewFit(view, selected);
        return <section key={view.crew.uid} aria-label={`Claim for ${view.crew.name}`} className={`wf-subject-drop ${over === view.crew.uid ? 'is-drag-over' : ''}`}
          onDragOver={e => {if (mine && fit.eligible && !busy && e.dataTransfer.types.includes(JOB_DRAG)) {e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(view.crew.uid);}}}
          onDragLeave={() => setOver('')} onDrop={e => {e.preventDefault(); setOver(''); if (mine) claim(e.dataTransfer.getData(JOB_DRAG), view.crew.uid);}}>
          <CrewCard view={view} context={context} selected={selected} compact highlight={Boolean(selected && index < 2)}>
            {mine ? <button className="wf-primary wf-full" disabled={!canClaim || !fit.eligible} onClick={() => selected && claim(selected.uid, view.crew.uid)}>{view.work.length ? 'Claim additional job for crew' : 'Claim for my crew'}</button>
              : <p className="wf-owner-note">{view.leader?.display_name ?? 'The crew leader'} claims for this crew.</p>}
          </CrewCard>
        </section>;
      })}
      <h4 className="wf-rail-section">Individual workers · crews of 1</h4>
      {workers.map(person => {
        const fit = individualFit(person, tasks, selected, deployments);
        const workerWork = individualWork(person, tasks, deployments);
        const mine = person.uid === context.employee_uid;
        return <section key={person.uid} aria-label={`Claim individually as ${person.display_name}`} className={`wf-individual-card tone-${fit.tone} ${over === person.uid ? 'is-drag-over' : ''}`}
          onDragOver={e => {if (mine && fit.eligible && !busy && e.dataTransfer.types.includes(JOB_DRAG)) {e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(person.uid);}}}
          onDragLeave={() => setOver('')} onDrop={e => {e.preventDefault(); setOver(''); if (mine) claim(e.dataTransfer.getData(JOB_DRAG));}}>
          <div className="wf-card-top"><span className={`wf-dot tone-${fit.tone}`} /><span>{fit.tone === 'busy' ? 'Has active work' : fit.tone === 'available' ? 'Available' : 'Unavailable'}</span><b className="wf-person-count">1 person</b></div>
          <h4>{person.display_name}{mine ? ' · you' : ''}</h4><p>{person.trade || 'Flexible worker'}</p>
          <div className="wf-job-metadata"><span>{areaName(workerWork.area, context)}</span><span>{shiftName(workerWork.shift, context)}</span></div>
          {workerWork.current && <p>{workerWork.current.title} · {workerWork.current.status.replaceAll('_', ' ')}</p>}
          <small>{selected ? fit.reasons.join(' · ') || fit.matches.join(' · ') : person.skills.join(', ') || 'Skills not recorded'}</small>
          {mine ? <button className="wf-primary wf-full" disabled={!canClaim || !fit.eligible} onClick={() => selected && claim(selected.uid)}>{fit.tone === 'busy' ? 'Claim additional job for myself' : 'Claim for myself'}</button>
            : <p className="wf-owner-note">This worker claims their own jobs.</p>}
        </section>;
      })}
    </aside></div>
    <details className="wf-panel wf-settings"><summary>Shift, location, attendance & work-type settings</summary><PlanningSettings {...props} /></details>
  </>;
}

export function JobCard({job, selected, available, onSelect, context, employees, crews, run, busy}: Shared & {
  job: Task; selected: boolean; available: boolean; onSelect: (uid: string) => void;
}) {
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [eventError, setEventError] = useState('');
  const [decision, setDecision] = useState('verify');
  const mine = ownsTask(job, context);
  function action(name: string, note = '') {void run(() => request(`/workforce/tasks/${job.uid}/dispatch`, 'POST', {action: name, note}));}
  return <article className={`wf-job-card ${selected ? 'is-selected' : ''}`} draggable={available && !busy}
    onDragStart={e => {e.dataTransfer.setData(JOB_DRAG, job.uid); e.dataTransfer.effectAllowed = 'move'; onSelect(job.uid);}}>
    <div className="wf-card-top"><span className={`wf-status wf-status-${job.status}`}>{available ? 'Available' : job.status.replaceAll('_', ' ')}</span><span className={`wf-priority wf-priority-${job.priority}`}>{job.priority}</span>
      <span className="wf-job-audience">{!job.is_flexible ? 'Crew work order' : job.claim_mode === 'crew' ? 'Crew' : job.claim_mode === 'either' ? 'Crew / individual' : 'Individual'}</span></div>
    <h3>{available ? <button type="button" className="wf-job-select" onClick={() => onSelect(job.uid)}>{job.title}</button> : job.title}</h3>
    <div className="wf-job-metadata"><span>{typeName(job.task_type, context)}</span><span>{areaName(job.work_area_uid, context)}</span><span>{shiftName(job.shift_uid, context)}</span></div>
    {job.description && <p>{displayNote(job.description)}</p>}
    {Boolean(job.required_skills.length) && <div className="wf-skill-tags">{job.required_skills.map(s => <span key={s}>{s.replaceAll('_', ' ')}</span>)}</div>}
    {job.assigned_crew_uid && <p className="wf-assigned-to">Crew: {crews.find(c => c.uid === job.assigned_crew_uid)?.name ?? job.assigned_crew_uid}</p>}
    {job.assigned_personnel_uid && <p className="wf-assigned-to">Worker: {employees.find(p => p.uid === job.assigned_personnel_uid)?.display_name ?? job.assigned_personnel_uid}</p>}
    <div className="wf-actions">{available && <button className={selected ? 'wf-primary' : ''} onClick={() => onSelect(job.uid)}>{selected ? 'Job selected · choose a crew or worker' : 'Compare fit / claim'}</button>}
      {job.is_flexible && mine && ['assigned', 'denied'].includes(job.status) && <button className="wf-primary" onClick={() => action('start')}>Start work</button>}
      {job.is_flexible && mine && job.status === 'in_progress' && <button className="wf-primary" onClick={() => action('complete')}>Complete & submit</button>}
      {job.is_flexible && mine && ['assigned', 'in_progress', 'denied'].includes(job.status) && <button onClick={() => action('release')}>Release job</button>}
      {job.is_flexible && context.can_dispatch && job.status === 'draft' && !job.published_at && <button onClick={() => action('publish')}>Publish job</button>}
      {job.is_flexible && context.can_dispatch && isOpen(job) && <button onClick={() => action('cancel')}>Cancel</button>}
    </div>
    {job.is_flexible && context.can_dispatch && job.status === 'submitted' && !mine && <form className="wf-form" onSubmit={event => {const data = form(event); action(decision, value(data, 'note'));}}>
      <Field label="Review decision"><select value={decision} onChange={e => setDecision(e.target.value)}><option value="verify">Verify completed work</option><option value="reject">Return for rework</option></select></Field>
      <Field label="Review note"><input name="note" required={decision === 'reject'} /></Field><button>Save review</button></form>}
    {job.review_note && <p className="wf-review-note">Review: {job.review_note}</p>}
    {job.started_at && <small>Started {dateTime(job.started_at)}</small>}
    {(context.can_dispatch || mine || Boolean(job.assigned_crew_uid)) && <details onToggle={event => {if (event.currentTarget.open) request<TaskEvent[]>(`/workforce/tasks/${job.uid}/events`).then(setEvents).catch(e => setEventError(e.message));}}>
      <summary>Task events</summary>{eventError && <p role="alert">{eventError}</p>}{events.map(e => <p key={e.id}>{dateTime(e.created_at)} · {e.event_type} · {e.actor_user_uid}</p>)}</details>}
  </article>;
}
