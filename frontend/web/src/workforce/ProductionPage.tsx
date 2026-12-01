import {useEffect, useState} from 'react';
import type {AuthUser} from '../types';
import {request, type Production} from './api';
import {type Shared, AreaOptions, CrewOptions, Field, areaName, dateTime, decimal, displayNote, form, today, typeName, value} from './ui';

export function ProductionPage(props: Shared & {entries: Production[]; summary: Production[]; user: AuthUser | null; focusUid?: string}) {
  const {context, entries, crews, summary} = props;
  const [crew, setCrew] = useState('');
  const [status, setStatus] = useState(!props.focusUid && context.can_review_production ? 'pending' : 'all');
  useEffect(() => {if (props.focusUid) {setStatus('all'); setCrew(''); requestAnimationFrame(() => document.getElementById(`wf-report-${props.focusUid}`)?.scrollIntoView({behavior: 'smooth', block: 'center'}));}}, [props.focusUid]);
  const visible = entries.filter(e => (!crew || e.crew_uid === crew) && (status === 'all' || e.review_status === status));
  const reportable = crews.filter(c => c.active && context.reportable_crew_uids.includes(c.uid));
  const visibleCrews = crews.filter(c => context.visible_production_crew_uids.includes(c.uid));
  return <>
    <div className="wf-section-intro"><div><h2>{context.can_review_production ? 'Production review' : 'Crew production'}</h2><p>{context.can_review_production
      ? 'Review reports from crew leaders. Accept them, record a correction, or deny with a reason.'
      : reportable.length ? 'Report your crew output and labor-hours, then follow the manager review.' : 'View your crew reports and manager decisions. Reporting is reserved for crew leaders.'}</p></div>
      <span className="wf-count">{entries.filter(e => e.review_status === 'pending').length} awaiting review</span></div>
    {reportable.length > 0 && (context.can_review_production ? <details className="wf-panel wf-production-entry"><summary>Report production on behalf of a crew</summary><ProductionForm {...props} reportable={reportable} /></details>
      : <section className="wf-panel wf-production-entry"><h3>Report production</h3><ProductionForm {...props} reportable={reportable} /></section>)}
    {!context.can_review_production && !reportable.length && <p className="wf-read-only-note">Read-only view · crew members see the same production records as their leader.</p>}
    <div className="wf-production-layout"><section className="wf-panel"><div className="wf-panel-heading"><h3>{context.can_review_production ? 'Reported production' : 'Reports & decisions'}</h3><b className="wf-count">{visible.length}</b></div>
      <div className="wf-report-filters"><Field label="Crew"><select value={crew} onChange={e => setCrew(e.target.value)}><option value="">All my visible crews</option><CrewOptions crews={visibleCrews} /></select></Field>
        <Field label="Review status"><select value={status} onChange={e => setStatus(e.target.value)}><option value="all">All reports</option><option value="pending">Awaiting review</option><option value="accepted">Accepted</option><option value="modified">Modified by manager</option><option value="denied">Denied</option></select></Field></div>
      {visible.map(entry => <ReportCard key={entry.uid} entry={entry} {...props} />)}
      {!visible.length && <div className="wf-empty">No production reports match this view.</div>}
    </section><aside className="wf-panel wf-productivity"><h3>Productivity</h3><p className="wf-muted">Quantity per crew labor-hour. Rates use the latest manager correction; original reports remain in the ledger.</p>
      {summary.filter(s => !crew || s.crew_uid === crew).map((s, i) => <div className="wf-productivity-row" key={i}>
        <strong>{crews.find(c => c.uid === s.crew_uid)?.name ?? s.crew_uid}</strong><span>{typeName(s.task_type, context)} · {areaName(s.work_area_uid, context)}</span>
        <div className="wf-rate-numbers"><span><b>{decimal(s.reported_rate)}</b><small>reported {s.unit} / h</small></span><span><b>{decimal(s.accepted_rate)}</b><small>accepted {s.unit} / h</small></span></div>
        <p>{decimal(s.reported_quantity)} reported · {decimal(s.accepted_quantity)} accepted · {decimal(s.labor_hours)} h</p><small>{s.pending_qc_records ?? 0} reports pending review</small>
      </div>)}
      <p className="wf-muted">Crew output is not allocated to individual members.</p>
    </aside></div>
  </>;
}

function ProductionForm({context, crews, tasks, scope, run, reportable}: Shared & {reportable: Shared['crews']}) {
  const [crewUid, setCrewUid] = useState(reportable[0]?.uid ?? '');
  const [taskUid, setTaskUid] = useState('');
  const [taskType, setTaskType] = useState(context.definitions.find(d => d.active)?.uid ?? '');
  const [area, setArea] = useState(context.work_areas[0]?.uid ?? '');
  const jobs = tasks.filter(t => t.assigned_crew_uid === crewUid);
  return <form className="wf-form" onSubmit={event => {const data = form(event); void run(() => request(`/workforce/production${scope}`, 'POST', {
    crew_uid: crewUid, task_uid: taskUid || null, task_type: taskType, work_area_uid: area,
    work_date: value(data, 'date'), reported_quantity: Number(value(data, 'quantity')), labor_hours: Number(value(data, 'hours')), note: value(data, 'note')}));}}>
    <div className="wf-form-grid"><Field label="Reporting crew"><select required value={crewUid} onChange={e => {setCrewUid(e.target.value); setTaskUid('');}}><CrewOptions crews={crews.filter(c => reportable.some(r => r.uid === c.uid))} /></select></Field>
      <Field label="Work order · optional"><select value={taskUid} onChange={e => {setTaskUid(e.target.value); const task = jobs.find(t => t.uid === e.target.value); if (task) {setTaskType(task.task_type); setArea(task.work_area_uid);}}}><option value="">Report without a work-order link</option>{jobs.map(t => <option key={t.uid} value={t.uid}>{t.title}</option>)}</select></Field>
      <Field label="Work type"><select value={taskType} required onChange={e => {setTaskType(e.target.value); setTaskUid('');}}>{context.definitions.filter(d => d.active || d.uid === taskType).map(d => <option key={d.uid} value={d.uid}>{d.name} · {d.unit}</option>)}</select></Field>
      <Field label="Location"><select value={area} required onChange={e => setArea(e.target.value)}><AreaOptions context={context} /></select></Field>
      <Field label="Work date"><input name="date" type="date" required defaultValue={today()} /></Field><Field label={`Reported output · ${context.definitions.find(d => d.uid === taskType)?.unit ?? 'items'}`}><input name="quantity" type="number" required min="0" step="0.001" /></Field>
      <Field label="Total crew labor-hours"><input name="hours" type="number" required min="0.001" step="0.001" placeholder="4 workers × 8 h = 32 labor-hours" /></Field></div>
    <Field label="Work completed / reporting note"><textarea name="note" /></Field><button className="wf-primary">Submit production report</button>
  </form>;
}

export function ReportCard({entry, context, crews, employees, user, run}: Shared & {entry: Production; user: AuthUser | null}) {
  const [decision, setDecision] = useState<'accept' | 'modify' | 'deny'>('accept');
  const [reviewOpen, setReviewOpen] = useState(false);
  const canReview = context.can_review_production && entry.reported_by !== user?.uid;
  const crew = crews.find(c => c.uid === entry.crew_uid);
  const reporter = employees.find(e => e.user_uid === entry.reported_by);
  return <article id={`wf-report-${entry.uid}`} className={`wf-production-report review-${entry.review_status}`}>
    <div className="wf-panel-heading"><div><h4>{crew?.name ?? entry.crew_uid}</h4><p>{entry.work_date} · {areaName(entry.work_area_uid, context)}</p></div><span className={`wf-review-badge review-${entry.review_status}`}>{entry.review_status === 'pending' ? 'Awaiting review' : entry.review_status}</span></div>
    <p>{typeName(entry.task_type, context)}<small className="wf-reporter">Reported by {reporter?.display_name ?? entry.reported_by}</small></p>
    <div className="wf-report-values"><span><small>Reported output</small><b>{decimal(entry.reported_quantity)} <small>{entry.unit}</small></b></span><span><small>Crew labor-hours</small><b>{decimal(entry.labor_hours)} <small>h</small></b></span><span><small>Accepted output</small><b>{entry.accepted_quantity === null ? '—' : decimal(entry.accepted_quantity)} <small>{entry.unit}</small></b></span></div>
    {(Number(entry.effective_reported_quantity) !== Number(entry.reported_quantity) || Number(entry.effective_labor_hours) !== Number(entry.labor_hours)) && <p className="wf-correction-note">Manager correction: {decimal(entry.effective_reported_quantity)} {entry.unit} · {decimal(entry.effective_labor_hours)} labor-hours. Original values retained above.</p>}
    {entry.note && <p className="wf-report-note">{displayNote(entry.note)}</p>}
    {entry.qc_review?.note && <p className="wf-review-note"><strong>Manager reason:</strong> {entry.qc_review.note}</p>}
    {canReview && <div className="wf-actions">
      {entry.review_status === 'pending' && <button className="wf-primary" onClick={() => void run(() => request(`/workforce/production/${entry.uid}/qc`, 'POST', {decision: 'accept', note: 'Accepted as reported.'}))}>Accept report</button>}
      <button onClick={() => {setDecision('modify'); setReviewOpen(!reviewOpen || decision !== 'modify');}}>Modify</button>
      <button className="wf-danger" onClick={() => {setDecision('deny'); setReviewOpen(!reviewOpen || decision !== 'deny');}}>Deny</button>
      {entry.review_status !== 'pending' && <button onClick={() => {setDecision('accept'); setReviewOpen(!reviewOpen || decision !== 'accept');}}>Review again</button>}
    </div>}
    {canReview && reviewOpen && <form className="wf-review-form wf-form" key={`${entry.uid}-${decision}`} onSubmit={event => {
      const data = form(event); void run(async () => {await request(`/workforce/production/${entry.uid}/qc`, 'POST', {decision,
        note: value(data, 'reason'), ...(decision === 'deny' ? {} : {accepted_quantity: Number(value(data, 'accepted'))}),
        ...(decision === 'modify' ? {adjusted_reported_quantity: Number(value(data, 'quantity')), adjusted_labor_hours: Number(value(data, 'hours'))} : {})}); setReviewOpen(false);});
    }}><h4>{decision === 'modify' ? 'Modify reported production' : decision === 'deny' ? 'Deny this report' : 'Review this report'}</h4>
      {decision === 'modify' && <div className="wf-form-grid"><Field label={`Corrected reported output · ${entry.unit}`}><input name="quantity" type="number" min="0" step="0.001" defaultValue={entry.effective_reported_quantity} required /></Field>
        <Field label="Corrected crew labor-hours"><input name="hours" type="number" min="0.001" step="0.001" defaultValue={entry.effective_labor_hours} required /></Field></div>}
      {decision !== 'deny' && <Field label={`Accepted output · ${entry.unit}`}><input name="accepted" type="number" min="0" step="0.001" defaultValue={entry.accepted_quantity ?? entry.effective_reported_quantity} required /></Field>}
      <Field label={decision === 'accept' ? 'Review note' : 'Reason · sent to the reporting leader'}><textarea name="reason" required={decision !== 'accept'} /></Field>
      <p className="wf-muted">{decision === 'accept' ? 'The review is recorded in the production history.' : 'An in-app notification will be sent to the reporting leader. The original report stays in the ledger.'}</p>
      <button className={decision === 'deny' ? 'wf-danger' : 'wf-primary'}>{decision === 'deny' ? 'Deny & notify leader' : decision === 'modify' ? 'Save correction & notify leader' : 'Save review'}</button>
    </form>}
    {Boolean(entry.qc_history?.length) && <details><summary>Review history · {entry.qc_history?.length}</summary>{entry.qc_history?.map(q => <div className="wf-review-history" key={q.uid}>
      <small>{dateTime(q.created_at)} · {q.reviewed_by}</small><p>{q.decision} · {decimal(q.accepted_quantity)} accepted{q.adjusted_reported_quantity !== null ? ` · corrected output ${decimal(q.adjusted_reported_quantity)}` : ''}{q.adjusted_labor_hours !== null ? ` · corrected hours ${decimal(q.adjusted_labor_hours)}` : ''}</p><p>{q.note}</p></div>)}</details>}
  </article>;
}
