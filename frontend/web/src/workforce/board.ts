import type {Context, Crew, Deployment, Employee, Task} from './api';

export const JOB_DRAG = 'application/x-workforce-job';
export const WORKER_DRAG = 'application/x-workforce-worker';
export const isOpen = (task: Task) => !['approved', 'cancelled', 'abandoned', 'superseded'].includes(task.status);

export type CrewView = {
  crew: Crew; members: Employee[]; leader: Employee | undefined; memberCount: number; availableCount: number;
  work: Task[]; completed: number; totalWork: number; current: Task | undefined;
  area: string | null; shift: string | null; available: boolean; reason: string; skills: string[];
};
export function crewView(crew: Crew, tasks: Task[], deployments: Deployment[], employees: Employee[], at = Date.now()): CrewView {
  const members = crew.members.filter(m => m.active).map(m => employees.find(p => p.uid === m.personnel_uid)).filter((p): p is Employee => Boolean(p));
  const working = members.filter(p => p.active && p.employment_status === 'active');
  const leaderUid = crew.members.find(m => m.active && m.role_in_crew === 'lead')?.personnel_uid;
  const leader = working.find(p => p.uid === leaderUid);
  const allWork = tasks.filter(t => t.assigned_crew_uid === crew.uid);
  const work = allWork.filter(isOpen).sort((a, b) => {
    const order: Record<string, number> = {in_progress: 0, submitted: 1, denied: 2, assigned: 3, draft: 4};
    return (order[a.status] ?? 5) - (order[b.status] ?? 5) || a.uid.localeCompare(b.uid);
  });
  const deployment = deployments.filter(d => d.crew_uid === crew.uid && new Date(d.effective_at).getTime() <= at && (!d.ended_at || new Date(d.ended_at).getTime() > at))
    .sort((a, b) => b.effective_at.localeCompare(a.effective_at))[0];
  const available = crew.active && crew.metadata_json?.availability !== 'unavailable' && Boolean(leader) && working.length > 0;
  const reason = !crew.active ? 'Crew inactive' : crew.metadata_json?.availability === 'unavailable' ? String(crew.metadata_json.availability_note || 'Marked unavailable')
    : !leader ? 'Leader unavailable / on leave' : working.length === 0 ? 'No available members' : '';
  return {crew, members, leader, memberCount: crew.members.filter(m => m.active).length, availableCount: working.length,
    work, current: work[0], completed: allWork.filter(t => t.status === 'approved').length, totalWork: allWork.length,
    area: work[0]?.work_area_uid || deployment?.work_area_uid || null,
    shift: work[0]?.shift_uid || deployment?.shift_uid || null, available, reason,
    skills: [...new Set(working.flatMap(p => p.skills))]};
}

export type Fit = {score: number; eligible: boolean; tone: 'available' | 'busy' | 'unavailable'; reasons: string[]; matches: string[]};
export function crewFit(view: CrewView, task?: Task | null): Fit {
  const reasons = view.available ? [] : [view.reason];
  const matches: string[] = [];
  let score = view.available ? (view.work.length ? 35 : 100) : -1000;
  if (task) {
    if (task.claim_mode === 'individual') reasons.push('Individual worker job');
    const missing = task.required_skills.filter(s => !view.skills.includes(s));
    if (missing.length) reasons.push('Needs ' + missing.join(', '));
    if (view.area === task.work_area_uid) {score += 25; matches.push('Same location');}
    if (task.shift_uid && view.shift === task.shift_uid) {score += 20; matches.push('Same shift');}
    if (!missing.length) {score += 15; matches.push('Skills fit');}
    if (reasons.length && view.available) score -= 400;
  }
  return {score, eligible: reasons.length === 0, tone: reasons.length ? 'unavailable' : view.work.length ? 'busy' : 'available', reasons, matches};
}

export function individualWork(person: Employee, tasks: Task[], deployments: Deployment[] = [], at = Date.now()) {
  const work = tasks.filter(t => t.assigned_personnel_uid === person.uid && isOpen(t));
  const current = work.find(t => t.status === 'in_progress') ?? work[0];
  const deployment = deployments.filter(d => d.personnel_uid === person.uid && new Date(d.effective_at).getTime() <= at && (!d.ended_at || new Date(d.ended_at).getTime() > at))
    .sort((a, b) => b.effective_at.localeCompare(a.effective_at))[0];
  return {work, current, area: current?.work_area_uid || deployment?.work_area_uid || null, shift: current?.shift_uid || deployment?.shift_uid || null};
}

export function individualFit(person: Employee, tasks: Task[], task?: Task | null, deployments: Deployment[] = []): Fit {
  const reasons: string[] = [];
  const matches: string[] = [];
  if (!person.active || person.employment_status !== 'active') reasons.push('Worker unavailable / on leave');
  if (task?.claim_mode === 'crew') reasons.push('Crew job');
  const missing = task?.required_skills.filter(s => !person.skills.includes(s)) ?? [];
  if (missing.length) reasons.push('Needs ' + missing.join(', '));
  if (task && !missing.length) matches.push('Skills fit');
  const current = individualWork(person, tasks, deployments);
  const busy = current.work.length > 0;
  let score = reasons.length ? -1000 : busy ? 35 : 100;
  if (task && current.area === task.work_area_uid) {score += 25; matches.push('Same location');}
  if (task?.shift_uid && current.shift === task.shift_uid) {score += 20; matches.push('Same shift');}
  return {eligible: reasons.length === 0, tone: reasons.length ? 'unavailable' : busy ? 'busy' : 'available',
    score, reasons, matches};
}

export function unassignedWorkers(employees: Employee[], crews: Crew[]): Employee[] {
  const assigned = new Set(crews.flatMap(c => c.members.filter(m => m.active).map(m => m.personnel_uid)));
  return employees.filter(p => !assigned.has(p.uid)).sort((a, b) => Number(b.active) - Number(a.active) || a.display_name.localeCompare(b.display_name));
}

export function filterCrews(views: CrewView[], filters: {area: string; shift: string; work: string}, selected: Task | null, rank: string): CrewView[] {
  return views.filter(v => (!filters.area || v.area === filters.area) && (!filters.shift || v.shift === filters.shift) &&
    (!filters.work || v.crew.crew_type === filters.work || v.work.some(t => t.task_type === filters.work)))
    .sort((a, b) => rank === 'name' ? a.crew.name.localeCompare(b.crew.name) : rank === 'load' ? a.work.length - b.work.length || a.crew.name.localeCompare(b.crew.name)
      : crewFit(b, selected).score - crewFit(a, selected).score || a.crew.name.localeCompare(b.crew.name));
}

export function ownsTask(task: Task, context: Context): boolean {
  return Boolean(context.employee_uid && (task.assigned_personnel_uid === context.employee_uid ||
    (task.assigned_crew_uid && context.led_crew_uids.includes(task.assigned_crew_uid))));
}
