import type { FormEvent, ReactNode } from 'react';
import type { Context, Crew, Deployment, Employee, Task } from './api';

export type Run = (work: () => Promise<unknown>) => Promise<void>;
export type Shared = { context: Context; employees: Employee[]; crews: Crew[]; tasks: Task[]; deployments: Deployment[]; scope: string; run: Run; busy: boolean };
export const split = (entry: FormDataEntryValue | null) => String(entry ?? '').split(',').map(s => s.trim()).filter(Boolean);
export const value = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
export const dateTime = (date: string | null) => date ? new Date(date).toLocaleString() : 'Current';
export const today = () => new Date().toLocaleDateString('en-CA');
export const decimal = (number: number | null | undefined) => number == null ? 'Pending' : Number(number).toLocaleString(undefined, { maximumFractionDigits: 2 });
export const displayNote = (text: string) => text.replace(/\[Sample set:[^\]]*\]\s*/g, '').trim();
export const form = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); return new FormData(event.currentTarget); };
export function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="wf-field"><span>{label}</span>{children}</label>; }
export function EmployeeOptions({ employees }: { employees: Employee[] }) { return <>{employees.filter(e => e.active).map(e => <option key={e.uid} value={e.uid}>{e.display_name} · {e.employee_uid}</option>)}</>; }
export function AreaOptions({ context }: { context: Context }) { return <>{context.work_areas.map(a => <option key={a.uid} value={a.uid}>{a.room_id}</option>)}</>; }
export function CrewOptions({ crews }: { crews: Crew[] }) { return <>{crews.filter(c => c.active).map(c => <option key={c.uid} value={c.uid}>{c.name}</option>)}</>; }
export const closed = (task: Task) => ['approved', 'cancelled', 'abandoned', 'superseded'].includes(task.status);
export const areaName = (uid: string | null | undefined, context: Context) => context.work_areas.find(a => a.uid === uid)?.room_id ?? 'Any location';
export const typeName = (uid: string, context: Context) => context.definitions.find(d => d.uid === uid)?.name ?? uid;
export const shiftName = (uid: string | null | undefined, context: Context) => context.shifts.find(s => s.uid === uid)?.name ?? 'Flexible shift';
