# LBB01 workforce sample data

Loaded on 2026-10-29 using the existing application APIs. All sample people, crews, tasks, shifts, qualifications and quantities are fictional and labeled `DEMO`. Existing LBB01 employees and all other project records were retained.

Open `http://localhost:5173`, select LBB01, open Workforce and press Refresh. No rebuild or restart is needed after loading data.

## What was added

| Sample | Count / purpose |
| --- | --- |
| Employees | 9, employee IDs `DEMO-LBB-001` through `DEMO-LBB-009` |
| Crews | Fiber Crew Alpha and Copper Crew Bravo, each with a leader, assistant and member |
| Flexible tasks | 12 original individual jobs plus 6 crew/either-audience jobs, spanning available, draft, assigned, in progress, submitted, denied and approved |
| Crew work orders | 2, providing task-linked production and crew participation history |
| Shifts | Day 07:00–15:30 and overnight 19:00–03:30, America/Chicago |
| Deployments | 2 crew assignments and 1 temporary individual assignment |
| Production | 4 original reports, 2 with QC acceptance and 2 pending QC |
| Attendance | 7 supervisor-verified individual records totaling 52 labor-hours |
| Task definition | Combined patching and rack dressing, unit `racks` |

The Fiber crew has recorded leader/assistant transitions. Casey Park has a closed membership and an employment change to leave. The flexible Test Operator has an individual deployment and documented hours. These examples make history visible without inferring individual output from crew quantities.

## Test the workflow in your current browser session

The existing default `dev` account keeps its manager role and is linked to the new `DEMO - Test Operator (you)` employee. It was not linked to either pre-existing employee. This enables worker actions in the current local development session while preserving manager tools. Other sample accounts use the existing viewer application role; sample leads and the General Foreman have workforce supervisor permissions in their dossiers.

1. **Employees:** inspect dossiers, skills, synthetic qualifications and contact details. Open Maya Chen's leadership history, Casey Park's past membership and leave status, and the Test Operator's documented hours.
2. **Crews:** change an assistant to leader and inspect the resulting history. The former leader becomes an assistant. A current leader cannot simply be removed.
3. **Assignments:** the integrated flexible-work queue is now the default tab. Select/drag a job to see ranked crew/individual cards. Claim for yourself through the Test Operator card. Only the current leader can claim for a crew; HR can change leadership in Crews to test that role. Location/shift configuration remains under settings.
4. **My crew / me:** one task is assigned to you and one is in progress. Test Start → Complete & submit or Release. The fiber-splicing example requires a skill the Test Operator lacks and is blocked by the server.
5. **To verify / History:** two other workers' submissions can be verified or returned for rework. History contains the approved example and events. Self-verification remains blocked.
6. **Production:** managers can accept, modify with a reason, or deny pending demo reports. Corrections preserve originals and notify the reporting leader through the Updates inbox. Crew leaders report their own crew output; members see the same records read-only.

All records were created through normal endpoints, so server timestamps, task events, roster history, employment history and audit records are populated. Sample hours are observed attendance examples; they are not allocated from crew output automatically.

## Construction status integration boundary

Crew deployment and production/QC entry do not change topology construction status. Flexible task completion moves a work order to `submitted`; supervisor verification moves it to `approved`.

The existing manager-only `POST /tasks/{task_uid}/apply` endpoint can apply an approved work order with explicit `task_entities` and a `target_payload`. Its current effects are:

- Cable target: update `cables.import_status` through the existing mutation and operation-log machinery.
- Device/cabinet target: update the existing `lifecycle_status` through that same machinery.

The HR task form currently does not expose topology target selection, desired status or Apply controls. The apply endpoint also does not map workforce task definitions or production quantities to `construction_phase`, cable `progress`, or `current_phase`. Completing or verifying an HR task alone will therefore not update those fields. This is a remaining integration gap, not an automatic link between production and construction progress.

The demo work orders intentionally have no topology targets or desired status payload. Loading the samples generated zero topology operations and left the existing 1,007,303 cables intact. Do not treat demo quantities as project production evidence.

## Rerunning the sample loader

```powershell
docker cp scripts/seed_hr_crew_demo.py ai-dc-infra-graph-backend:/tmp/seed_hr_crew_demo.py
docker exec ai-dc-infra-graph-backend python /tmp/seed_hr_crew_demo.py --project LBB01 --date 2026-10-29
```

The loader is restricted to the local default development manager and LBB01. It uses deterministic demo employee/crew/task IDs, detects conflicting IDs, and adds missing examples without resetting records you have edited or tasks you have advanced. Rerunning with the same date was verified to add zero duplicate records. It never deletes data, applies topology changes, or creates another employee directory/task architecture.

Seed namespace: personnel, crew and task IDs begin with `lbb01-demo-hr-`; descriptions/notes carry `[Sample set: hr-crew-v1-demo; project: LBB01]`. Demo accounts begin with `lbb01-demo-hr-user-`; the Test Operator uses the already-existing `dev` account. Demo company is `DEMO Workforce - synthetic test data`, and contact emails use the reserved `.invalid` domain.
