import {useEffect, useState} from 'react';
import type {AuthUser} from '../types';
import {request, type Context, type Crew, type Deployment, type Employee, type Notification, type Production, type Task} from './api';
import {AssignmentBoard} from './AssignmentBoard';
import {CrewBoard} from './CrewBoard';
import {Employees} from './Employees';
import {ProductionPage} from './ProductionPage';
import {dateTime, type Shared} from './ui';
import './workforce.css';

export function WorkforcePage({project, user}: {project: string; user: AuthUser | null}) {
  const [tab, setTab] = useState('Assignments');
  const [context, setContext] = useState<Context | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [production, setProduction] = useState<Production[]>([]);
  const [summary, setSummary] = useState<Production[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [focusReport, setFocusReport] = useState('');
  const scope = `?project_uid=${encodeURIComponent(project)}`;
  useEffect(() => {
    let live = true;
    setError('');
    (async () => {
      const ctx = await request<Context>(`/workforce/context${scope}`);
      const [people, teams, jobs, assignments, entries, totals, updates] = await Promise.all([
        request<Employee[]>(`/workforce/employees${scope}`), request<Crew[]>(`/workforce/crews${scope}`),
        request<Task[]>(`/workforce/work-orders${scope}`), request<Deployment[]>(`/workforce/deployments${scope}`),
        request<Production[]>(`/workforce/production${scope}`), request<Production[]>(`/workforce/production-summary${scope}`),
        request<Notification[]>(`/workforce/notifications${scope}`),
      ]);
      if (live) {
        setContext(ctx); setEmployees(people); setCrews(teams); setTasks(jobs); setDeployments(assignments);
        setProduction(entries); setSummary(totals); setNotifications(updates);
      }
    })().catch(e => {if (live) setError(String(e.message));});
    return () => {live = false;};
  }, [scope, revision]);
  useEffect(() => {
    let live = true;
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const [jobs, updates, teams, people, assignments, ctx] = await Promise.all([
          request<Task[]>(`/workforce/work-orders${scope}`), request<Notification[]>(`/workforce/notifications${scope}`),
          request<Crew[]>(`/workforce/crews${scope}`), request<Employee[]>(`/workforce/employees${scope}`),
          request<Deployment[]>(`/workforce/deployments${scope}`),
          request<Context>(`/workforce/context${scope}`),
        ]);
        if (live) {setTasks(jobs); setNotifications(updates); setCrews(teams); setEmployees(people); setDeployments(assignments); setContext(ctx);}
        if (tab === 'Production') {
          const [entries, totals] = await Promise.all([request<Production[]>(`/workforce/production${scope}`), request<Production[]>(`/workforce/production-summary${scope}`)]);
          if (live) {setProduction(entries); setSummary(totals);}
        }
      } catch (e) {if (live) setError(`Live refresh failed: ${e instanceof Error ? e.message : String(e)}`);}
      finally {inFlight = false;}
    }, 5000);
    return () => {live = false; window.clearInterval(timer);};
  }, [scope, tab]);
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setError(''); setNotice('');
    try {await work(); setRevision(r => r + 1); setNotice('Saved.');}
    catch (e) {setError(e instanceof Error ? e.message : String(e));}
    finally {setBusy(false);}
  }
  const shared: Shared | null = context && {context, employees, crews, tasks, deployments, scope, run, busy};
  const unread = notifications.filter(n => !n.read_at).length;
  return <section className="wf-page">
    <div className="wf-heading wf-page-heading"><div><span className="eyebrow">{project} · Workforce</span><h2>Workforce management</h2></div>
      <div className="wf-header-actions"><details className="wf-updates"><summary>Updates <b className={unread ? 'has-unread' : ''}>{unread}</b></summary>
        <div className="wf-updates-menu"><h3>Your production updates</h3>{notifications.map(n => <article key={n.uid} className={n.read_at ? '' : 'is-unread'}><strong>{n.title}</strong><p>{n.message}</p><small>{dateTime(n.created_at)}</small>
          <div className="wf-actions"><button onClick={() => {setFocusReport(n.production_uid); setTab('Production');}}>Open report</button>{!n.read_at && <button disabled={busy} onClick={() => void run(() => request(`/workforce/notifications/${n.uid}/read`, 'POST'))}>Mark read</button>}</div></article>)}
          {!notifications.length && <p>No production review updates yet.</p>}</div></details>
        <button disabled={busy} onClick={() => setRevision(r => r + 1)}>Refresh</button></div>
    </div>
    <nav className="segmented-control wf-tabs" aria-label="Workforce sections">
      {['Assignments', 'Crews', 'Production', 'Employees'].map(name => <button key={name} aria-current={tab === name ? 'page' : undefined} className={tab === name ? 'is-active' : ''} onClick={() => setTab(name)}>{name}</button>)}
    </nav>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <p className="wf-save-notice" role="status">{notice}</p>}
    {!shared ? <p>{error ? 'Workforce data could not be loaded.' : 'Loading workforce…'}</p> : <fieldset disabled={busy} className="wf-content" aria-busy={busy}>
      {tab === 'Assignments' && <AssignmentBoard {...shared} project={project} />}
      {tab === 'Crews' && <CrewBoard {...shared} project={project} />}
      {tab === 'Production' && <ProductionPage {...shared} entries={production} summary={summary} user={user} focusUid={focusReport} />}
      {tab === 'Employees' && <Employees {...shared} user={user} project={project} />}
    </fieldset>}
  </section>;
}
