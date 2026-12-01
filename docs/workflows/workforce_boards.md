# Workforce boards and production review

The Workforce view now opens in **Assignments**, followed by **Crews**, **Production**, and **Employees**. The previous Task Pool is integrated into Assignments as the flexible-work queue.

## Assignments: publish and claim

Managers/authorized publishers create work orders using the existing task architecture. A published job can allow an individual, a crew, or either. Existing V1 jobs retain their individual-only claim mode; new jobs created in the UI default to either.

The desktop layout uses 62% for the queue and 38% for crew/worker cards. Select or drag a job to compare candidates. A crew's current leader can drop it onto their own crew card or use **Claim for my crew**. A flexible worker can drop it onto their own individual card or use **Claim for myself**. Individual cards are views over existing employees, with a crew size of one; no extra employee or crew records are created.

Managers can see suitability but cannot claim for a crew they do not lead. Emergency supervisor reassignment remains available through the existing dispatch API, while the normal UI workflow is publisher → leader/worker claim → start → complete → supervisor verification.

Job audiences, current employment, crew leadership, availability and skills are checked server-side. PostgreSQL serializes claims on the original task row, and a database constraint permits exactly one subject: a crew or an individual. A crew and an individual racing for an either-audience job produce one winner and a 409 conflict for the loser. Crew skills are the union of active members' documented skills. Only the current leader can start, complete or release a crew's job; crew members can read it and its events.

The card rank combines availability, required skills, current location, current shift and open work. Shift/location matches are preferences rather than hard schedule restrictions. Colors always have text labels:

- **Green:** available and suitable for the selected job.
- **Orange:** already has active work; another job can be queued.
- **Red:** unavailable, no available leader, or missing required qualifications for that job audience/skill set.

Available, My crew / me, To verify, Drafts and History keep different workflow states accessible. Shift, location, attendance and work-type configuration remains in a collapsed settings panel. The work-order completion indicator counts verified work orders, not construction-phase percentages or inferred production.

## Crews: cards and roster

Cards show work type, location, shift, leader, roster/available counts, current work-order status and verified/open work-order counts. Filter by shift, location or work type, and arrange by fit/availability, load or name.

HR managers can drag an unassigned worker from the right panel onto a crew. A select-worker/Add-button alternative supports keyboard and mobile use. Recruitment locks the employee and rejects a stale attempt if another crew has already recruited that worker. Existing membership history is still maintained by the same roster service. Legacy explicit membership tools remain available for intentional role/membership changes.

Crew availability is stored in existing crew metadata, with an audit event. HR managers or that crew's leader can mark it unavailable with a reason such as vacation. Inactive/on-leave workers do not contribute to a crew's skills or available headcount. A crew without an available leader cannot claim work.

## Production: reporting, review and notifications

- **Crew leader:** submits output, crew labor-hours, date/location/work type, and optionally a matching crew work order; can see their crew's reports and manager decisions.
- **Crew member:** sees their own crew's reports and summaries, with no report/review editing controls. Both write permissions are also denied server-side.
- **Manager / Site Manager / General Foreman:** sees reported production across project crews and can accept, modify or deny. HR managers retain an optional report-on-behalf form for compatibility.

Original reports remain immutable. An accepted review can use the full quantity or an explicitly accepted quantity bounded by the current report. A modification records corrected reported quantity and/or labor-hours, accepted quantity and a required reason as a new review version. Accepted output cannot exceed the corrected report. A denial requires a reason and records zero accepted output without erasing the original reported quantity or labor spent. Corrections feed productivity summaries while original values and every review remain visible.

Modification/denial creates an **in-app notification** for the reporter and the crew's current linked leader. The Updates inbox is scoped to the signed-in recipient, refreshes every five seconds, links to Production, and supports marking notices read. No email, Slack or third-party message is sent. Review, notification and audit writes share one transaction. A reporter cannot review their own report.

## Schema and verification

Migration `b42a91d6e8f0` follows `a31f87c902de`. It adds task claim audience/claimant/shift, replaces the individual-only constraint with exclusive crew-or-individual checks, adds production decision/correction fields and a workforce notification table. Existing task IDs, statuses, events, production reports and review quantities remain intact. Downgrade refuses to discard crew claims, corrections or notifications.

Validation includes 20 PostgreSQL integration tests (including mixed-subject claim races, leader/member authorization, concurrent worker recruitment and manager notification/correction history), 30 targeted backend unit tests, 10 workforce rendering/ranking/drop-handler checks, the existing 96 frontend routing checks, and a TypeScript/Vite production build.

Browser checks cover the desktop 62%/38% panels, suitability reordering, live claim/release controls, manager correction/denial forms, and a 390px mobile layout without horizontal overflow. Native dragging was inconclusive through the browser automation bridge; component tests exercise both drop handlers through their HTTP requests, and explicit claim/recruit controls provide keyboard and touch alternatives.

The local rollout backed up PostgreSQL to `data/exports/workforce-boards-20261029-104215.dump` before applying `b42a91d6e8f0` and rebuilding/restarting the backend and frontend. The existing 1,007,303 cable records were retained.

The seed loader adds six more labeled crew/either-audience jobs alongside the original twelve individual jobs. It preserves existing demo states and real project data.

## Boundaries

These are workforce work-order and production views. Construction phases/cable progress are not automatically changed; the existing explicit topology Apply workflow remains separate. Individual-worker jobs remain individual task records, and crew production is never allocated to individuals. Flexible workers can claim/complete solo jobs; production reports in this version still belong to persistent crews and their leaders. Ranking is explainable matching, not scheduling optimization or a guarantee of staffing coverage.
