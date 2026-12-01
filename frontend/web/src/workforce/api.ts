const base = import.meta.env.VITE_API_BASE_URL ?? '';

export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(typeof error.detail === 'string' ? error.detail : `Request failed (${response.status}). Check the form values.`);
  }
  return response.json();
}

export type Employee = {
  uid: string; employee_uuid: string; employee_uid: string; display_name: string; project_uid: string;
  user_uid: string | null; email?: string | null; phone?: string | null; trade: string; company: string;
  active: boolean; employment_status: string; skills: string[]; qualifications?: Record<string, unknown>[];
  dossier?: Record<string, unknown>; operational_role: string; can_dispatch: boolean;
};
export type Crew = { uid: string; name: string; active: boolean; crew_type: string;
  metadata_json: Record<string, unknown>;
  members: { personnel_uid: string; role_in_crew: string; active: boolean; personnel: { display_name: string } }[] };
export type Definition = { uid: string; name: string; unit: string; responsibilities: string[]; required_skills: string[]; active: boolean };
export type Shift = { uid: string; name: string; start_time: string; end_time: string; timezone: string };
export type Context = { employee_uid: string | null; can_manage_hr: boolean; can_dispatch: boolean;
  can_review_production: boolean; reportable_crew_uids: string[]; visible_production_crew_uids: string[]; led_crew_uids: string[];
  projects: {uid: string; name: string}[];
  work_areas: { uid: string; room_id: string }[]; shifts: Shift[]; definitions: Definition[] };
export type Deployment = { uid: string; crew_uid: string | null; personnel_uid: string | null; work_area_uid: string;
  shift_uid: string | null; effective_at: string; ended_at: string | null; note: string; participation?: string };
export type Task = { uid: string; title: string; description: string; task_type: string; status: string; priority: string;
  is_flexible: boolean; assigned_crew_uid: string | null; claim_mode: 'individual' | 'crew' | 'either';
  claimed_by_personnel_uid: string | null; shift_uid: string | null; created_at: string;
  work_area_uid: string; required_skills: string[]; assigned_personnel_uid: string | null; published_at: string | null;
  claimed_at: string | null; started_at: string | null; submitted_at: string | null; reviewed_at: string | null; review_note: string };
export type Production = { uid: string; crew_uid: string; task_type: string; work_area_uid: string; work_date: string;
  task_uid: string | null; note: string; created_at: string;
  review_status: 'pending' | 'accepted' | 'modified' | 'denied'; effective_reported_quantity: number; effective_labor_hours: number;
  qc_history?: ProductionReview[]; qc_review: ProductionReview | null;
  unit: string; reported_quantity: number; accepted_quantity: number | null; labor_hours: number; reported_rate: number;
  accepted_rate: number | null; reported_by: string; pending_qc_records?: number };
export type History = { project_uid: string; documented_labor_hours: number; task_types: string[];
  project_experience: {project_uid: string; project_name: string; documented_labor_hours: number}[];
  memberships: { uid: string; crew_uid: string; role_in_crew: string; effective_at: string; ended_at: string | null }[];
  employment: { uid: string; effective_at: string; snapshot: Record<string, unknown> }[];
  deployments: Deployment[]; attendance: { uid: string; work_date: string; labor_hours: number; verified_by: string }[];
  individual_tasks: { uid: string; title: string; task_type: string; status: string; verified: boolean }[];
  crew_tasks: { uid: string; title: string; task_type: string; status: string }[] };
export type TaskEvent = { id: number; event_type: string; created_at: string; actor_user_uid: string; payload: Record<string, unknown> };
export type ProductionReview = {uid: string; created_at: string; accepted_quantity: number; reviewed_by: string; note: string;
  decision: 'accept' | 'modify' | 'deny'; adjusted_reported_quantity: number | null; adjusted_labor_hours: number | null};
export type Notification = {uid: string; title: string; message: string; created_at: string; read_at: string | null; production_uid: string};
