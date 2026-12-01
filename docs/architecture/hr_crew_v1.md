# HR & Crew Management V1

## Audit completed before implementation

The initial audit found the following existing systems, which this implementation extends:

| Area | Existing implementation | Gap identified |
| --- | --- | --- |
| Application | FastAPI routers in `backend/api`, SQLAlchemy 2 sessions, PostgreSQL JSONB, one Alembic revision graph | No workforce service or UI |
| Employees | `personnel`: string primary key, project-scoped human employee ID, linked user, contact, trade, company, active flag and metadata; `/personnel` CRUD and status | No permanent UUID, qualifications, dossier access controls, employment versions or work history |
| Crews | `crews`, `crew_members`; composite crew/personnel current membership; lead/member/foreman roles | Roster overwrites history; multiple leads possible; no dated deployments or shifts |
| Work orders | `tasks`, `task_entities`, `task_events`; creation, assignment, transitions, submission/review, approved topology application and row locking for application | Hardcoded task types; no published worker pool, atomic claims or worker identity checks |
| Other task concepts | Cable progress configuration and change-order task plans | These describe topology progress or generate existing work orders; they are not workforce queues and remain in place |
| Locations | Existing `projects`, `buildings`, `rooms` and topology inventory | No workforce shift/deployment references; rooms are reused as work areas |
| Production | Cable progress/status and operation/entity history | No crew output ledger, labor-hours or independent QC acceptance |
| Authorization | Manager/editor/viewer checks, in-memory development users, caller role headers and default development manager | Development identity was unsuitable for sensitive personnel deployment |
| Frontend | React 19, TypeScript, Vite; component-local state, fetch, panels and segmented navigation; five-second operation polling | No personnel, crew, production or dispatch screens |
| Tests | unittest backend tests, opt-in PostgreSQL integration checks, Node/esbuild React checks | No workforce membership, production or claim-race checks |

No repository AGENTS.md instructions were found. No destructive migration or parallel employee, crew or work-order entity was necessary.

## Data and compatibility decisions

Migration `a31f87c902de`, following `3a7c0d9e5f21`, adds workforce configuration and history. Migration `b42a91d6e8f0` extends it with crew self-claiming and production review/correction notifications; see [Workforce boards](../workflows/workforce_boards.md). Apply the current head with the repository virtual environment:

```powershell
& .venv/Scripts/python.exe -m alembic upgrade head
```

The existing personnel, crew, task and task-event primary keys and references stay intact. New employees receive a UUID primary key by default plus a distinct immutable `employee_uuid`; legacy IDs remain usable. Existing UUIDs are deterministically backfilled from the original personnel ID. A database trigger prevents UUID changes. `employee_uid` remains the human-readable, project-unique ID.

Employees can transfer between projects through the dossier's current-project field. Their canonical personnel ID and permanent UUID remain unchanged. Memberships close in the original project, employment snapshots retain both projects, and work history continues to include prior projects. Transfer requires replacing a crew leader first and releasing/reassigning/closing open individual work orders. Duplicate human IDs or linked accounts at the destination are rejected. Creating a second dossier for an existing person does not merge their identity automatically.

`crew_members` remains the compatibility projection of the current roster. `crew_membership_history` stores effective/ended versions. All roster mutation routes, including approved task content application, use the same history service. A crew row lock serializes changes, and a PostgreSQL partial unique index permits one active lead. Replacing a lead demotes the previous lead to assistant and records both versions. Removing a current lead requires a replacement first. Employment deactivation closes current memberships.

Legacy leadless crews and legacy callers that create a crew before configuring its roster are preserved. They must receive a designated leader before new workforce deployments or production entry. If legacy crews have multiple active leads, migration retains the earliest lead, converts others to assistant leaders and preserves the original roles as closed history. Inactive legacy membership end dates were never recorded; the migration uses its execution time as the baseline end date and does not invent earlier dates.

New history/configuration tables:

- `employment_history`, `crew_membership_history`: employment and leadership versions.
- `work_shifts`: project-local named shifts, local start/end times and an IANA timezone; overnight shifts are supported.
- `crew_deployments`: dated crew or individual assignments to existing rooms, optionally with shifts and planned ends; current deployments can be ended.
- `task_definitions`: stable global string IDs, name, unit, responsibilities, required skills and active state. Multiple responsibilities can share one definition. Existing task types are seeded unchanged. IDs cannot be renamed through the API.
- `workforce_attendance`: supervisor-verified individual hours by date, area and optional crew/work order. Per-person daily totals cannot exceed 24 hours, including concurrent entries.
- `crew_production`, `production_reviews`: original crew output entries and append-only QC revisions.
- `workforce_audit`: actor, timestamp and significant personnel, roster, configuration, deployment, attendance and production changes. Audit payloads list changed fields rather than private personnel values.

Downgrade rejects removal once workforce activity has been recorded. Export and plan any rollback of populated workforce data explicitly; upgrade does not remove existing project data.

## Authorization and deployment

Existing manager/editor/viewer roles remain compatible. Workforce permissions are checked server-side:

| Capability | Required access |
| --- | --- |
| Public directory, rosters and assignments | Manager, or an active linked employee in the project |
| Edit personnel, employment, qualifications, roster, shifts and definitions | Manager |
| Read contact details and certificate information | The employee or a manager |
| Read personnel notes / legacy metadata | Manager |
| Read derived individual history | The employee or a manager |
| Publish, reassign, cancel or verify flexible work; deployment and attendance entry | Manager, Site Manager, General Foreman, or Lead with explicit `can_dispatch` grant |
| Report crew production | Current crew leader, or manager reporting on behalf of a crew |
| Read crew production | Current members of that crew; managers / Site Managers / General Foremen can see the project |
| Review production | Manager, Site Manager or General Foreman, distinct from its reporter |
| Claim a flexible task | Eligible linked employee individually, or the current leader of an eligible crew, according to the job audience |
| Start, complete or release | The current individual claimant or the current leader of the claiming crew |
| Verify completion, output or attendance | A different supervisor; self-verification is rejected |

Private fields are also redacted from legacy nested crew and task personnel responses. Employee searches no longer match against hidden email addresses.

For an actual personnel deployment, set `AUTH_MODE=trusted_proxy` and provide `AUTH_PROXY_SECRET` to the backend. Compose forwards these environment settings. The authenticating reverse proxy must strip incoming `X-User-Uid`, `X-User-Role` and `X-Auth-Token`, then inject its authenticated user ID and `X-Auth-Token` over a protected backend connection. Keep the secret server-side; never configure it in Vite or send it to browser code. The backend compares the proxy secret and loads the account role/active state from PostgreSQL; caller-supplied roles are ignored. Missing identities, unknown modes, missing secrets and inactive/unprovisioned accounts fail closed.

Provision the first manager in PostgreSQL through the deployment's administrative process. Subsequent accounts can be provisioned by a manager through the directory UI or existing `/auth/users/{uid}` route, then linked to an employee dossier. This change does not provide an identity provider or an SSO login page.

`AUTH_MODE=development` deliberately retains the repository's previous default-manager/header behavior for local compatibility. It is not authentication for a personnel deployment. The supplied nginx/Vite configuration routes API requests; it does not authenticate users. Trusted proxy mode requires an external authenticating gateway.

## Dispatch behavior

Flexible work orders use the existing `/tasks` creation endpoint with `is_flexible=true`, an existing task definition, a work area and no initial assignee. The definition's required skills are copied to the work order, together with any additional task requirements. An authorized supervisor publishes the draft through `/workforce/tasks/{uid}/dispatch`.

The original status vocabulary is reused:

```text
draft + published_at -> assigned (claim) -> in_progress (start)
                                             |
                                             v
                                  submitted (worker completion)
                                             |
                                  approved / denied (supervisor review)
```

Releasing open claimed work clears the current claimant and returns it to the published pool. Denied work may be restarted or released. Supervisors may reassign open work with a reason; completed submissions must be reviewed first. Cancelled and approved work cannot be reclaimed.

Every dispatch action locks the canonical PostgreSQL task row with `SELECT ... FOR UPDATE NOWAIT` inside the transaction. A concurrent edit or claim returns HTTP 409; the losing transaction creates no claim event. Eligibility is checked server-side, and claiming also locks the employee against concurrent project/eligibility changes. Existing assignment/status routes reject flexible work so they cannot bypass claim ownership or verification rules. The existing approved-work topology application endpoint is retained and is not invoked automatically.

Creation, publication, claim, release, reassignment, start, submission, review and cancellation use the original `task_events` table. Timestamps come from the server/database; clients cannot submit lifecycle timestamps. Task cards refresh every five seconds across clients, refresh immediately after local changes and show conflicts when another client wins. No websocket service or new frontend dependency is introduced.

## Production and work-history evidence

Production is recorded by crew, task definition, room and work date. Optional work-order links must match the crew and task type. Original reports cannot be edited/deleted through the API. The output unit and definition are snapshotted, so subsequent definition changes do not reinterpret historical production.

QC reviews append accepted quantities and reviewer notes. Quantities range from zero to the reported output. The latest review determines current accepted output; all earlier reviews remain visible in the ledger. Summary groups include crew, definition, room and unit. Reported rate is `sum(reported output) / sum(crew labor-hours)`, not an average of entry rates. Accepted rate uses accepted output over the same total hours, with a separate pending-QC count. An individual pending entry has a null accepted rate.

Crew labor-hours are aggregate hours, e.g. four workers × eight hours = 32 labor-hours. They are never divided among employees automatically. Individual documented hours come only from supervisor-verified attendance, preventing double counting against crew production or elapsed task time.

Work history combines dated memberships, overlapping deployments, employment snapshots, attendance and task participation events. Project transfers retain earlier evidence. A released/reassigned task stays in the earlier claimant's participation history, but supervisor-verified completion belongs only to the employee who actually submitted that completed task. Approved individual task completion does not establish an individual output quantity. Crew participation is labeled separately.

## UI and API entry points

The Workforce view opens in Assignments, then Crews, Production and Employees. Task Pool is integrated into Assignments. The assignment board has a 62/38 work queue and ranked crew/worker cards; crew leaders claim for their crews and flexible workers claim individually. Crew cards support roster recruitment from an unassigned-worker rail. Production separates leader reporting, manager review and member read-only views, with correction/denial notices in an in-app inbox. Employee/account creation, dossiers, project transfer, dated deployments, shift/work-type configuration, attendance, review history and task events remain available. See [Workforce boards](../workflows/workforce_boards.md) for current behavior. Vite/nginx route `/personnel`, `/crews` and `/workforce`.

New endpoints are grouped under `/workforce` and use the same sessions, auth dependency, error status patterns and PostgreSQL storage guard as the existing task routes. FastAPI's `/docs` contains request schemas. `/workforce/audit` exposes recent project history to managers.

## V1 limitations

- Employees have one current project, with historical experience retained across transfers. Concurrent multi-project employee placement and automatic deduplication of independently created dossiers are not included.
- Dated memberships support current or backdated changes that do not precede the current version; future roster scheduling and arbitrary historical corrections are not included.
- Shifts are reusable templates. Overlapping deployments are allowed for temporary/support work; there is no schedule optimizer, coverage validator or automatic attendance generation.
- Skills and qualification records are manager-maintained. Task eligibility checks required skills, without certificate-expiry or jurisdictional compliance logic.
- Original production and attendance entries are retained. Managers can record production quantity/hour corrections as append-only reviews; attendance corrections still need a future explicit adjustment workflow. V1 has no attribution of crew output to individuals.
- Current legacy crew-task assignments are interpreted with membership dates; legacy data lacking events or effective dates cannot reconstruct exact historical participation.
- Directory/history/production lists are intended for MVP project sizes; advanced pagination, exports, search analytics and reporting are not included.
- The workforce UI currently uses English labels. It follows the existing panels/navigation without adding localization keys for these new screens.
- Crew assignments, production/QC and HR task verification do not automatically change topology construction phases or status. The legacy manager Apply endpoint supports explicit cable status and device/cabinet lifecycle status updates, but HR target/status selection and Apply controls, and phase/progress mappings, remain unimplemented.
- Payroll, comprehensive HR compliance, scheduling optimization and predictive analytics are outside scope.

## Verification

New tests cover membership versions and leader replacement, real PostgreSQL claim races and locked-row conflicts, lifecycle ownership, legacy-route bypass prevention, privacy/project authorization, trusted-proxy role spoofing, project transfers, historical completion credit, attendance and weighted production/QC calculations.

```powershell
& .venv/Scripts/python.exe -m unittest tests.unit.test_workforce -v
$env:RUN_WORKFORCE_POSTGRESQL_TESTS='1'
# Set DATABASE_URL to a test PostgreSQL instance. Tests create and remove only a generated schema.
& .venv/Scripts/python.exe -m unittest tests.integration.test_workforce_postgresql -v
& .venv/Scripts/python.exe -m alembic upgrade head --sql
Set-Location frontend/web
npm.cmd run build
npm.cmd run test:routing
```

Migration validation includes upgrading the full revision chain with seeded legacy employees, crews and tasks, confirming UUID/history backfills and preservation of old IDs. Browser verification uses synthetic records in a temporary PostgreSQL instance and covers dossier/history, production, roster and task-pool rendering, task acceptance, and a 390-pixel mobile viewport.

Recorded results for this implementation:

| Check | Result |
| --- | --- |
| Workforce, model, change-order, JSON database and topology API unit modules (`ACTIVE_PROJECT_UID=MSK01`) | 32 passed |
| New isolated-schema PostgreSQL workforce tests | 15 passed |
| Existing PostgreSQL personnel/crew/task API integration test | 1 passed |
| Frontend routing and component checks | 96 passed |
| TypeScript + Vite production build | Passed |
| Full Alembic offline SQL generation and diff whitespace check | Passed |
| Browser and mobile checks using synthetic data | Passed |

Full backend discovery was attempted but not completed: it includes lengthy unrelated ingestion/routing checks. Its default-project assertion expected MSK01 while the application defaults to LBB01; the JSON and related unit modules passed when rerun with the expected test project setting. The results above are targeted checks, not a claim that the complete backend suite passed. Initial migration tests used a temporary PostgreSQL 16 instance and left the user's project database unchanged.

## Local rollout on 2026-10-29

At the user's request, the existing Compose database was backed up and upgraded from `074ca9e2b613` through the three pending routing revisions to HR revision `a31f87c902de`. Backend and frontend images were rebuilt and services restarted. The active project remains LBB01, using the existing development authentication mode.

- Database backup: `data/exports/hr-crew-before-v1-20261029-003415.dump` (PostgreSQL custom archive, 71,112,811 bytes; archive listing verified).
- Previous app images retained under tag `pre-hr-v1-20261029-003428` for both backend and frontend.
- Before/after counts: 9 personnel, 8 crews, 10 tasks and 1,007,303 cables. All nine personnel received permanent UUIDs.
- Verified HTTP health and workforce endpoints through the frontend proxy, and opened the rebuilt Workforce directory and task pool in the browser.
- App URL: `http://localhost:5173`. Existing project data was retained; no sample workforce records were added.

At the user's subsequent request, labeled LBB01 sample workforce data was added on 2026-10-29. See [the sample workflow guide](../workflows/hr_crew_demo.md) for its inventory, testing steps, rerun instructions and topology integration boundary. The sample loader is `scripts/seed_hr_crew_demo.py`.

## Modified files

| Purpose | Files |
| --- | --- |
| Canonical entities and legacy route integration | `backend/persistence/postgresql/models.py`, `backend/api/tasks.py`, `backend/main.py` |
| Workforce configuration, history and rules | `backend/persistence/postgresql/workforce_models.py`, `backend/schemas/workforce.py`, `backend/services/workforce.py`, `backend/api/workforce.py` |
| Authentication and deployment configuration | `backend/api/auth.py`, `docker-compose.yml` |
| Workforce screens and React integration | `frontend/web/src/workforce/WorkforcePage.tsx`, `frontend/web/src/workforce/api.ts`, `frontend/web/src/workforce/workforce.css`, `frontend/web/src/App.tsx` |
| API proxy coverage | `frontend/web/vite.config.ts`, `frontend/web/nginx.conf` |
| Migration | `migrations/versions/a31f87c902de_hr_crew_v1.py` |
| Tests | `tests/unit/test_workforce.py`, `tests/integration/test_workforce_postgresql.py` |
| Audit, decisions, setup, limitations and verification | `docs/architecture/hr_crew_v1.md` |
