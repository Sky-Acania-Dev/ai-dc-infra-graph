"""HR and dispatch views over the existing personnel, crew and task architecture."""
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from backend.api.auth import AuthUser, UserRole, current_user, require_manager
from backend.api import tasks as legacy
from backend.core.config import DEFAULT_PROJECT_UID
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql import workforce_models as wf
from backend.schemas.workforce import (AttendanceRequest, CrewAvailabilityRequest, DefinitionRequest, DeploymentRequest, DispatchRequest,
    EmployeeUpdate, MembershipRequest, ProductionRequest, RecruitRequest, ReviewRequest, ShiftRequest)
from backend.services import workforce as service

router = APIRouter(prefix='/workforce', tags=['workforce'], dependencies=[Depends(legacy._require_postgresql)])


def _scoped(session: Session, model, uid: str, project_uid: str):
    row = session.get(model, uid)
    if row is None or row.project_uid != project_uid or getattr(row, 'deleted_at', None):
        raise HTTPException(404, 'Record was not found in this project.')
    return row


@router.get('/context')
def context(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        employee = service.require_project(session, user, project_uid)
        reviewer, visible_crews, reportable_crews = service.production_crews(session, user, project_uid)
        return {
            'employee_uid': employee.uid if employee else None,
            'can_manage_hr': user.role == UserRole.MANAGER,
            'can_dispatch': service.is_supervisor(user, employee),
            'can_review_production': reviewer,
            'reportable_crew_uids': reportable_crews,
            'visible_production_crew_uids': visible_crews,
            'led_crew_uids': [m.crew_uid for m in service.crew_memberships(session, employee) if m.role_in_crew == 'lead'],
            'projects': [{'uid': r.uid, 'name': r.full_name or r.uid} for r in session.scalars(select(db.Project).where(
                db.Project.deleted_at.is_(None)).order_by(db.Project.uid))] if user.role == UserRole.MANAGER else [],
            'work_areas': [service.record_dict(r) for r in session.scalars(select(db.Room).where(
                db.Room.project_uid == project_uid, db.Room.deleted_at.is_(None)).order_by(db.Room.room_id))],
            'shifts': [service.record_dict(r) for r in session.scalars(select(wf.WorkShift).where(wf.WorkShift.project_uid == project_uid))],
            'definitions': [service.record_dict(r) for r in session.scalars(select(wf.TaskDefinition).order_by(wf.TaskDefinition.uid))],
        }


@router.get('/employees')
def employees(project_uid: str = DEFAULT_PROJECT_UID, q: str = '', user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        service.require_project(session, user, project_uid)
        query = select(db.Personnel).where(db.Personnel.project_uid == project_uid, db.Personnel.deleted_at.is_(None))
        if q.strip():
            query = query.where(or_(db.Personnel.display_name.ilike(f'%{q.strip()}%'), db.Personnel.employee_uid.ilike(f'%{q.strip()}%')))
        return [service.public_employee(row, user) for row in session.scalars(query.order_by(db.Personnel.display_name))]


@router.get('/employees/{personnel_uid}')
def employee_detail(personnel_uid: str, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        employee = legacy._get_active(session, db.Personnel, personnel_uid, 'Employee')
        service.require_project(session, user, employee.project_uid)
        return service.public_employee(employee, user)


@router.patch('/employees/{personnel_uid}')
def update_employee(personnel_uid: str, request: EmployeeUpdate, user: AuthUser = Depends(current_user)):
    require_manager(user)
    with legacy._session() as session, session.begin():
        employee = session.scalar(select(db.Personnel).where(db.Personnel.uid == personnel_uid,
                        db.Personnel.deleted_at.is_(None)).with_for_update())
        if employee is None:
            raise HTTPException(404, 'Employee was not found.')
        changes = request.model_dump(exclude_unset=True)
        old_project = employee.project_uid
        target_project = changes.get('project_uid')
        if target_project is not None and target_project != old_project:
            service.require_project(session, user, target_project)
            duplicate = session.scalar(select(db.Personnel.uid).where(db.Personnel.project_uid == target_project,
                db.Personnel.employee_uid == employee.employee_uid, db.Personnel.uid != employee.uid))
            if duplicate:
                raise HTTPException(409, 'Employee ID already exists in the destination project.')
            if session.scalar(select(db.Task.uid).where(db.Task.assigned_personnel_uid == employee.uid,
                db.Task.status.not_in(['approved', 'cancelled', 'abandoned', 'superseded'])).limit(1)):
                raise HTTPException(409, 'Release, reassign, or close individual work orders before transferring this employee.')
            # Close current memberships in their original project before moving the canonical employee.
            for member in session.scalars(select(db.CrewMember).where(db.CrewMember.personnel_uid == employee.uid,
                db.CrewMember.active.is_(True)).order_by(db.CrewMember.crew_uid)).all():
                service.set_membership(session, member.crew_uid, employee.uid, member.role_in_crew, False, user)
            if employee.user_uid:
                _validate_user_link(session, target_project, employee.user_uid, employee.uid)
            service.employment_snapshot(session, employee, user)
        for key, value in changes.items():
            if value is None and key not in {'email', 'phone', 'user_uid'}:
                raise HTTPException(422, f'{key} cannot be null.')
            if key == 'user_uid' and value is not None:
                _validate_user_link(session, employee.project_uid, value, employee.uid)
            setattr(employee, key, value)
        if 'employment_status' in changes:
            employee.active = employee.employment_status == 'active'
        employee.updated_at = service.now()
        service.end_inactive_memberships(session, employee, user)
        service.employment_snapshot(session, employee, user)
        service.audit(session, user, employee.project_uid, employee.uid, 'employee_updated', fields=sorted(changes))
        if old_project != employee.project_uid:
            service.audit(session, user, old_project, employee.uid, 'employee_transferred', destination=employee.project_uid)
        session.flush()
        return service.public_employee(employee, user)


def _validate_user_link(session: Session, project_uid: str, user_uid: str, employee_uid: str | None = None):
    session.execute(select(db.Project).where(db.Project.uid == project_uid).with_for_update())
    if session.get(db.User, user_uid) is None:
        raise HTTPException(422, 'Provision the authenticated user before linking an employee.')
    existing = session.scalar(select(db.Personnel).where(db.Personnel.project_uid == project_uid,
        db.Personnel.user_uid == user_uid, db.Personnel.uid != (employee_uid or ''), db.Personnel.deleted_at.is_(None)))
    if existing:
        raise HTTPException(409, 'This account is already linked to an employee in this project.')


@router.get('/crews')
def crews(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        service.require_project(session, user, project_uid)
        return [legacy._crew_record(session, c, include_members=True) for c in session.scalars(select(db.Crew).where(
            db.Crew.project_uid == project_uid, db.Crew.deleted_at.is_(None)).order_by(db.Crew.name))]


@router.put('/crews/{crew_uid}/members/{personnel_uid}')
def membership(crew_uid: str, personnel_uid: str, request: MembershipRequest, user: AuthUser = Depends(current_user)):
    require_manager(user)
    with legacy._session() as session, session.begin():
        service.set_membership(session, crew_uid, personnel_uid, request.role, request.active, user, request.effective_at)
        session.flush()
        return legacy._crew_record(session, session.get(db.Crew, crew_uid), include_members=True)


@router.post('/crews/{crew_uid}/recruit')
def recruit(crew_uid: str, request: RecruitRequest, user: AuthUser = Depends(current_user)):
    require_manager(user)
    with legacy._session() as session, session.begin():
        crew = legacy._get_active(session, db.Crew, crew_uid, 'Crew')
        if not crew.active:
            raise HTTPException(409, 'Inactive crews cannot recruit workers.')
        person = session.scalar(select(db.Personnel).where(db.Personnel.uid == request.personnel_uid,
            db.Personnel.project_uid == crew.project_uid, db.Personnel.deleted_at.is_(None)).with_for_update())
        if person is None:
            raise HTTPException(404, 'Employee was not found in this project.')
        other = session.scalar(select(db.CrewMember).where(db.CrewMember.personnel_uid == person.uid,
            db.CrewMember.active.is_(True), db.CrewMember.crew_uid != crew_uid).limit(1))
        if other:
            raise HTTPException(409, 'This worker has already joined another crew. Refresh the roster.')
        current = session.get(db.CrewMember, (crew_uid, person.uid))
        if current is None or not current.active:
            service.set_membership(session, crew_uid, person.uid, 'member', True, user)
        session.flush()
        return legacy._crew_record(session, crew, include_members=True)


@router.patch('/crews/{crew_uid}/availability')
def crew_availability(crew_uid: str, request: CrewAvailabilityRequest, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        crew = session.scalar(select(db.Crew).where(db.Crew.uid == crew_uid, db.Crew.deleted_at.is_(None)).with_for_update())
        if crew is None:
            raise HTTPException(404, 'Crew was not found.')
        employee = service.require_project(session, user, crew.project_uid)
        if user.role != UserRole.MANAGER and not service.leads_crew(session, employee, crew.uid):
            raise HTTPException(403, 'Only HR managers and this crew leader can change availability.')
        crew.metadata_json = {**crew.metadata_json, 'availability': request.availability, 'availability_note': request.reason}
        crew.updated_at = service.now()
        service.audit(session, user, crew.project_uid, crew.uid, 'crew_availability_changed', **request.model_dump())
        return legacy._crew_record(session, crew, include_members=True)


@router.put('/task-definitions/{definition_uid}')
def save_definition(definition_uid: str, request: DefinitionRequest, user: AuthUser = Depends(current_user)):
    require_manager(user)
    if request.uid != definition_uid:
        raise HTTPException(422, 'Definition ID must match the URL; IDs are permanent.')
    with legacy._session() as session, session.begin():
        row = session.get(wf.TaskDefinition, definition_uid)
        if row is None:
            row = wf.TaskDefinition(**request.model_dump())
            session.add(row)
        else:
            for key, value in request.model_dump(exclude={'uid'}).items():
                setattr(row, key, value)
        # Definitions are global configuration, so their audit uses the existing user's projects.
        legacy._ensure_user(session, user)
        for project in session.scalars(select(db.Project.uid)):
            service.audit(session, user, project, definition_uid, 'task_definition_saved')
        session.flush()
        return service.record_dict(row)


@router.post('/shifts')
def create_shift(request: ShiftRequest, project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    require_manager(user)
    with legacy._session() as session, session.begin():
        service.require_project(session, user, project_uid)
        if session.scalar(select(wf.WorkShift.uid).where(wf.WorkShift.project_uid == project_uid, wf.WorkShift.name == request.name)):
            raise HTTPException(409, 'Shift name already exists in this project.')
        row = wf.WorkShift(project_uid=project_uid, **request.model_dump())
        session.add(row)
        session.flush()
        service.audit(session, user, project_uid, row.uid, 'shift_created')
        return service.record_dict(row)


@router.get('/deployments')
def deployments(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        service.require_project(session, user, project_uid)
        return [service.record_dict(r) for r in session.scalars(select(wf.CrewDeployment).where(
            wf.CrewDeployment.project_uid == project_uid).order_by(wf.CrewDeployment.effective_at.desc()))]


@router.post('/deployments')
def create_deployment(request: DeploymentRequest, project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        service.require_supervisor(session, user, project_uid)
        _scoped(session, db.Room, request.work_area_uid, project_uid)
        subject = _scoped(session, db.Crew if request.crew_uid else db.Personnel,
                          request.crew_uid or request.personnel_uid, project_uid)
        if not subject.active:
            raise HTTPException(409, 'Deployment subject is inactive.')
        if request.crew_uid:
            service.require_crew_leader(session, request.crew_uid)
        if request.shift_uid:
            _scoped(session, wf.WorkShift, request.shift_uid, project_uid)
        row = wf.CrewDeployment(project_uid=project_uid, **request.model_dump())
        session.add(row)
        session.flush()
        service.audit(session, user, project_uid, row.uid, 'deployment_created')
        return service.record_dict(row)


@router.post('/deployments/{deployment_uid}/end')
def end_deployment(deployment_uid: str, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        row = session.scalar(select(wf.CrewDeployment).where(wf.CrewDeployment.uid == deployment_uid).with_for_update())
        if row is None:
            raise HTTPException(404, 'Deployment was not found.')
        service.require_supervisor(session, user, row.project_uid)
        at = service.now()
        if row.effective_at >= at or (row.ended_at and row.ended_at <= at):
            raise HTTPException(409, 'Only a current deployment may be ended.')
        row.ended_at = at
        service.audit(session, user, row.project_uid, row.uid, 'deployment_ended')
        return service.record_dict(row)


@router.post('/attendance')
def attendance(request: AttendanceRequest, project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        service.require_supervisor(session, user, project_uid)
        employee = _scoped(session, db.Personnel, request.personnel_uid, project_uid)
        if employee.user_uid == user.uid:
            raise HTTPException(403, 'A different supervisor must verify your attendance.')
        # Lock the employee so concurrent entries cannot exceed a 24-hour day.
        session.execute(select(db.Personnel).where(db.Personnel.uid == employee.uid).with_for_update())
        _scoped(session, db.Room, request.work_area_uid, project_uid)
        if request.crew_uid:
            _scoped(session, db.Crew, request.crew_uid, project_uid)
        if request.task_uid:
            _scoped(session, db.Task, request.task_uid, project_uid)
        total = session.scalar(select(func.coalesce(func.sum(wf.Attendance.labor_hours), 0)).where(
            wf.Attendance.personnel_uid == employee.uid, wf.Attendance.work_date == request.work_date))
        if total + request.labor_hours > 24:
            raise HTTPException(409, 'Documented attendance exceeds 24 hours for this employee and date.')
        legacy._ensure_user(session, user)
        row = wf.Attendance(project_uid=project_uid, verified_by=user.uid, **request.model_dump())
        session.add(row)
        session.flush()
        service.audit(session, user, project_uid, row.uid, 'attendance_verified', personnel_uid=employee.uid)
        return service.record_dict(row)


def _production_records(session: Session, project_uid: str, crew_uids: list[str] | None = None):
    result = []
    reviews = {}
    review_history = {}
    for review in session.scalars(select(wf.ProductionReview).join(wf.ProductionRecord,
        wf.ProductionRecord.uid == wf.ProductionReview.production_uid).where(wf.ProductionRecord.project_uid == project_uid)
        .order_by(wf.ProductionReview.created_at, wf.ProductionReview.uid)):
        reviews[review.production_uid] = review
        review_history.setdefault(review.production_uid, []).append(service.record_dict(review))
    for row in session.scalars(select(wf.ProductionRecord).where(wf.ProductionRecord.project_uid == project_uid)
                              .order_by(wf.ProductionRecord.work_date.desc(), wf.ProductionRecord.created_at.desc())):
        if crew_uids is not None and row.crew_uid not in crew_uids:
            continue
        review = reviews.get(row.uid)
        accepted = review.accepted_quantity if review else None
        effective_quantity = review.adjusted_reported_quantity if review and review.adjusted_reported_quantity is not None else row.reported_quantity
        effective_hours = review.adjusted_labor_hours if review and review.adjusted_labor_hours is not None else row.labor_hours
        result.append({**service.record_dict(row), 'accepted_quantity': accepted,
            'effective_reported_quantity': effective_quantity, 'effective_labor_hours': effective_hours,
            'review_status': {'accept': 'accepted', 'modify': 'modified', 'deny': 'denied'}[review.decision] if review else 'pending',
            'qc_review': service.record_dict(review) if review else None,
            'qc_history': review_history.get(row.uid, []),
            **service.production_rates(effective_quantity, accepted, effective_hours)})
    return result


@router.get('/production')
def production(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        _, visible, _ = service.production_crews(session, user, project_uid)
        return _production_records(session, project_uid, visible)


@router.post('/production')
def create_production(request: ProductionRequest, project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        _, _, reportable = service.production_crews(session, user, project_uid)
        if request.crew_uid not in reportable:
            raise HTTPException(403, 'Only this crew leader or an HR manager may report its production.')
        _scoped(session, db.Crew, request.crew_uid, project_uid)
        service.require_crew_leader(session, request.crew_uid)
        _scoped(session, db.Room, request.work_area_uid, project_uid)
        definition = session.get(wf.TaskDefinition, request.task_type)
        if definition is None or not definition.active:
            raise HTTPException(422, 'An active task definition is required.')
        if request.task_uid:
            task = _scoped(session, db.Task, request.task_uid, project_uid)
            if task.task_type != request.task_type or task.assigned_crew_uid != request.crew_uid:
                raise HTTPException(422, 'Work order must match the production crew and task type.')
        legacy._ensure_user(session, user)
        row = wf.ProductionRecord(project_uid=project_uid, unit=definition.unit,
             definition_snapshot=service.record_dict(definition), reported_by=user.uid, **request.model_dump())
        session.add(row)
        session.flush()
        service.audit(session, user, project_uid, row.uid, 'production_reported')
        return service.record_dict(row)


@router.post('/production/{production_uid}/qc')
def review_production(production_uid: str, request: ReviewRequest, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        row = session.scalar(select(wf.ProductionRecord).where(wf.ProductionRecord.uid == production_uid).with_for_update())
        if row is None:
            raise HTTPException(404, 'Production record was not found.')
        employee = service.require_project(session, user, row.project_uid)
        if not service.can_review_production(user, employee):
            raise HTTPException(403, 'A manager, Site Manager, or General Foreman must review production.')
        if row.reported_by == user.uid:
            raise HTTPException(403, 'A different supervisor must accept reported output.')
        previous = session.scalar(select(wf.ProductionReview).where(wf.ProductionReview.production_uid == row.uid)
            .order_by(wf.ProductionReview.created_at.desc(), wf.ProductionReview.uid.desc()).limit(1))
        quantity = request.adjusted_reported_quantity if request.adjusted_reported_quantity is not None else (
            previous.adjusted_reported_quantity if previous and previous.adjusted_reported_quantity is not None else row.reported_quantity)
        hours = request.adjusted_labor_hours if request.adjusted_labor_hours is not None else (
            previous.adjusted_labor_hours if previous and previous.adjusted_labor_hours is not None else row.labor_hours)
        accepted = Decimal(0) if request.decision == 'deny' else request.accepted_quantity if request.accepted_quantity is not None else quantity
        if accepted > quantity:
            raise HTTPException(422, 'Accepted quantity exceeds reported output.')
        legacy._ensure_user(session, user)
        review = wf.ProductionReview(production_uid=row.uid, reviewed_by=user.uid, decision=request.decision,
            accepted_quantity=accepted, note=request.note,
            adjusted_reported_quantity=quantity if quantity != row.reported_quantity else None,
            adjusted_labor_hours=hours if hours != row.labor_hours else None)
        session.add(review)
        session.flush()
        service.audit(session, user, row.project_uid, row.uid, 'production_qc_reviewed', review_uid=review.uid)
        if request.decision in {'modify', 'deny'}:
            recipients = {row.reported_by}
            recipients.update(session.scalars(select(db.Personnel.user_uid).join(db.CrewMember,
                db.CrewMember.personnel_uid == db.Personnel.uid).where(db.CrewMember.crew_uid == row.crew_uid,
                db.CrewMember.active.is_(True), db.CrewMember.role_in_crew == 'lead', db.Personnel.user_uid.is_not(None))))
            crew = session.get(db.Crew, row.crew_uid)
            for recipient in recipients - {user.uid}:
                session.add(wf.WorkforceNotification(project_uid=row.project_uid, recipient_user_uid=recipient,
                    actor_user_uid=user.uid, production_uid=row.uid,
                    title=f'Production report {"modified" if request.decision == "modify" else "denied"}',
                    message=f'{crew.name} · {row.work_date}: {quantity} {row.unit}, {hours} labor-hours. '
                            f'Accepted: {accepted}. Reason: {request.note}'))
        return service.record_dict(review)


@router.get('/production-summary')
def production_summary(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        _, visible, _ = service.production_crews(session, user, project_uid)
        groups = {}
        for row in _production_records(session, project_uid, visible):
            key = (row['crew_uid'], row['task_type'], row['work_area_uid'], row['unit'])
            item = groups.setdefault(key, dict(zip(('crew_uid','task_type','work_area_uid','unit'), key)) | {
                'reported_quantity': Decimal(0), 'accepted_quantity': Decimal(0), 'labor_hours': Decimal(0), 'pending_qc_records': 0})
            item['reported_quantity'] += row['effective_reported_quantity']
            item['labor_hours'] += row['effective_labor_hours']
            item['accepted_quantity'] += row['accepted_quantity'] or Decimal(0)
            item['pending_qc_records'] += row['accepted_quantity'] is None
        return [item | service.production_rates(item['reported_quantity'], item['accepted_quantity'], item['labor_hours'])
                for item in groups.values()]


@router.get('/employees/{personnel_uid}/history')
def employee_history(personnel_uid: str, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        employee = legacy._get_active(session, db.Personnel, personnel_uid, 'Employee')
        service.require_subject(session, user, employee)
        memberships = session.scalars(select(wf.MembershipHistory).where(wf.MembershipHistory.personnel_uid == personnel_uid)
                                     .order_by(wf.MembershipHistory.effective_at)).all()
        # Intersect dated crew participation with deployments; never use today's roster for historical credit.
        crew_uids = {m.crew_uid for m in memberships}
        deployment_rows = session.scalars(select(wf.CrewDeployment).where(or_(
            wf.CrewDeployment.personnel_uid == personnel_uid, wf.CrewDeployment.crew_uid.in_(crew_uids)))).all()
        deployments = []
        for row in deployment_rows:
            if row.personnel_uid == personnel_uid:
                deployments.append(service.record_dict(row) | {'participation': 'individual deployment'})
            for membership in memberships:
                if row.crew_uid == membership.crew_uid and (row.ended_at is None or membership.effective_at < row.ended_at) and (
                        membership.ended_at is None or row.effective_at < membership.ended_at):
                    start = max(row.effective_at, membership.effective_at)
                    ends = [d for d in (row.ended_at, membership.ended_at) if d is not None]
                    deployments.append(service.record_dict(row) | {'effective_at': start, 'ended_at': min(ends) if ends else None,
                                                                 'participation': 'crew participation'})
        attendance_rows = session.scalars(select(wf.Attendance).where(wf.Attendance.personnel_uid == personnel_uid)
                                         .order_by(wf.Attendance.work_date)).all()
        task_rows = session.scalars(select(db.Task).where(
            or_(db.Task.assigned_personnel_uid == personnel_uid, db.Task.uid.in_(select(db.TaskEvent.task_uid).where(
                db.TaskEvent.actor_personnel_uid == personnel_uid,
                db.TaskEvent.event_type.in_(['claimed', 'started', 'submitted', 'released'])))))).all()
        crew_tasks = []
        for task in session.scalars(select(db.Task).where(db.Task.assigned_crew_uid.in_(crew_uids))):
            at = task.started_at or task.created_at
            if any(m.crew_uid == task.assigned_crew_uid and m.effective_at <= at and (m.ended_at is None or at < m.ended_at)
                   for m in memberships):
                crew_tasks.append({'uid': task.uid, 'title': task.title, 'task_type': task.task_type,
                                   'status': task.status, 'participation': 'crew participation; individual output unverified'})
        employment = session.scalars(select(wf.EmploymentHistory).where(
                wf.EmploymentHistory.personnel_uid == personnel_uid).order_by(wf.EmploymentHistory.effective_at)).all()
        project_uids = ({employee.project_uid} | {a.project_uid for a in attendance_rows} | {t.project_uid for t in task_rows}
            | {d['project_uid'] for d in deployments}
            | {e.snapshot['project_uid'] for e in employment if e.snapshot.get('project_uid')})
        project_uids |= set(session.scalars(select(db.Crew.project_uid).where(db.Crew.uid.in_(crew_uids))))
        experience = [{'project_uid': p.uid, 'project_name': p.full_name or p.uid,
            'documented_labor_hours': sum((a.labor_hours for a in attendance_rows if a.project_uid == p.uid), Decimal(0))}
            for p in session.scalars(select(db.Project).where(db.Project.uid.in_(project_uids)).order_by(db.Project.uid))]
        return {
            'project_uid': employee.project_uid, 'employee_uuid': employee.employee_uuid,
            'employment': [service.record_dict(r) for r in employment], 'project_experience': experience,
            'memberships': [service.record_dict(r) for r in memberships],
            'leadership': [service.record_dict(r) for r in memberships if r.role_in_crew in {'lead', 'assistant_lead', 'foreman'}],
            'deployments': deployments, 'attendance': [service.record_dict(r) for r in attendance_rows],
            'documented_labor_hours': sum((r.labor_hours for r in attendance_rows), Decimal(0)),
            'individual_tasks': [{'uid': t.uid, 'title': t.title, 'task_type': t.task_type, 'status': t.status,
                'verified': t.status == 'approved' and t.submitted_by_personnel_uid == personnel_uid,
                'production_attribution': 'No individual output quantity recorded'} for t in task_rows],
            'crew_tasks': crew_tasks,
            'task_types': sorted({t.task_type for t in task_rows} | {t['task_type'] for t in crew_tasks}),
        }


@router.get('/audit')
def audit_history(project_uid: str = DEFAULT_PROJECT_UID, limit: int = Query(100, ge=1, le=500), user: AuthUser = Depends(current_user)):
    require_manager(user)
    with legacy._session() as session:
        return [service.record_dict(r) for r in session.scalars(select(wf.WorkforceAudit).where(
            wf.WorkforceAudit.project_uid == project_uid).order_by(wf.WorkforceAudit.created_at.desc()).limit(limit))]


@router.get('/task-pool')
def task_pool(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    return _work_orders(project_uid, user, flexible_only=True)


@router.get('/work-orders')
def work_orders(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    return _work_orders(project_uid, user, flexible_only=False)


def _work_orders(project_uid: str, user: AuthUser, *, flexible_only: bool):
    with legacy._session() as session:
        employee = service.require_project(session, user, project_uid)
        supervisor = service.is_supervisor(user, employee)
        memberships = service.crew_memberships(session, employee)
        member_crews = {m.crew_uid for m in memberships}
        led_crews = {m.crew_uid for m in memberships if m.role_in_crew == 'lead'}
        query = select(db.Task).where(db.Task.project_uid == project_uid, db.Task.deleted_at.is_(None))
        if flexible_only:
            query = query.where(db.Task.is_flexible.is_(True))
        result = []
        for task in session.scalars(query.order_by(db.Task.created_at.desc())):
            mine = bool(employee and (task.assigned_personnel_uid == employee.uid or task.assigned_crew_uid in member_crews))
            available = bool(task.is_flexible and task.status == 'draft' and task.published_at and (
                (task.claim_mode != 'crew' and service.eligible(employee, task)) or
                (task.claim_mode != 'individual' and any(service.crew_eligible(session, uid, task) for uid in led_crews))))
            if supervisor or mine or available:
                result.append(legacy._task_record(session, task))
        return result


@router.post('/tasks/{task_uid}/dispatch')
def dispatch(task_uid: str, request: DispatchRequest, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        task = legacy._locked_task(session, task_uid)
        if not task.is_flexible:
            raise HTTPException(409, 'This work order does not use flexible dispatch.')
        employee = service.require_project(session, user, task.project_uid)
        action = request.action
        supervisor_actions = {'publish', 'reassign', 'verify', 'reject', 'cancel'}
        if action in supervisor_actions:
            service.require_supervisor(session, user, task.project_uid)
        at = service.now()
        previous = {'status': task.status, 'assigned_personnel_uid': task.assigned_personnel_uid,
                    'assigned_crew_uid': task.assigned_crew_uid,
                    'started_at': task.started_at.isoformat() if task.started_at else None}
        actor = employee.uid if employee else None
        event = action
        if action == 'publish':
            if task.status != 'draft' or task.assigned_personnel_uid or task.assigned_crew_uid or task.published_at:
                raise HTTPException(409, 'Only an unpublished unassigned draft may be published.')
            task.published_at = at
            event = 'published'
        elif action == 'claim':
            if task.status != 'draft' or task.assigned_personnel_uid or task.assigned_crew_uid or not task.published_at:
                raise HTTPException(409, 'Task is no longer available.')
            if employee:
                employee = session.scalar(select(db.Personnel).where(db.Personnel.uid == employee.uid)
                    .with_for_update().execution_options(populate_existing=True))
            if request.crew_uid:
                session.execute(select(db.Crew).where(db.Crew.uid == request.crew_uid).with_for_update()
                                .execution_options(populate_existing=True))
                if task.claim_mode == 'individual':
                    raise HTTPException(422, 'This job is for an individual worker.')
                if not service.leads_crew(session, employee, request.crew_uid):
                    raise HTTPException(403, 'Only the current crew leader can claim for this crew.')
                if not service.crew_eligible(session, request.crew_uid, task):
                    raise HTTPException(409, 'Crew is unavailable or does not have the required skills.')
                task.assigned_crew_uid = request.crew_uid
            else:
                if task.claim_mode == 'crew':
                    raise HTTPException(422, 'A crew leader must claim this job for their crew.')
                if not service.eligible(employee, task):
                    raise HTTPException(403, 'Your active employee profile must meet the required skills.')
                task.assigned_personnel_uid = employee.uid
            task.claimed_by_personnel_uid = employee.uid
            task.status = 'assigned'
            task.claimed_at = at
            event = 'claimed'
        elif action == 'reassign':
            if task.status not in {'draft', 'assigned', 'in_progress', 'denied'} or bool(request.personnel_uid) == bool(request.crew_uid) or not request.note.strip():
                raise HTTPException(409, 'Reassignment requires an open task, one crew or employee, and a reason.')
            if request.crew_uid:
                session.execute(select(db.Crew).where(db.Crew.uid == request.crew_uid).with_for_update())
                if task.claim_mode == 'individual' or not service.crew_eligible(session, request.crew_uid, task):
                    raise HTTPException(422, 'Crew does not meet this task requirements.')
                task.assigned_crew_uid = request.crew_uid
                task.assigned_personnel_uid = None
                task.claimed_by_personnel_uid = None
            else:
                target = session.scalar(select(db.Personnel).where(db.Personnel.uid == request.personnel_uid,
                    db.Personnel.project_uid == task.project_uid, db.Personnel.deleted_at.is_(None)).with_for_update())
                if task.claim_mode == 'crew' or not service.eligible(target, task):
                    raise HTTPException(422, 'The employee does not meet task eligibility requirements.')
                task.assigned_personnel_uid = target.uid
                task.assigned_crew_uid = None
                task.claimed_by_personnel_uid = target.uid
            task.status = 'assigned'
            task.claimed_at = at
            task.started_at = None
            task.submitted_at = None
            task.submitted_by_personnel_uid = None
            event = 'assigned'
        elif action in {'verify', 'reject'}:
            if task.status != 'submitted':
                raise HTTPException(409, 'Only completed, submitted work can be reviewed.')
            submitter_uid = task.submitted_by_personnel_uid or task.assigned_personnel_uid or task.claimed_by_personnel_uid
            claimant = session.get(db.Personnel, submitter_uid) if submitter_uid else None
            if (claimant and claimant.user_uid == user.uid) or service.leads_crew(session, employee, task.assigned_crew_uid or ''):
                raise HTTPException(403, 'A different supervisor must verify this work.')
            task.status = 'approved' if action == 'verify' else 'denied'
            task.reviewed_at = at
            task.reviewed_by_user_uid = user.uid
            task.review_note = request.note
            event = task.status
        elif action == 'cancel':
            if task.status in {'approved', 'cancelled', 'abandoned', 'superseded'}:
                raise HTTPException(409, 'Task is already closed.')
            task.status = 'cancelled'
            task.cancelled_at = at
            event = 'cancelled'
        else:
            if employee is None or not (task.assigned_personnel_uid == employee.uid or (
                task.assigned_crew_uid and service.leads_crew(session, employee, task.assigned_crew_uid))):
                raise HTTPException(403, 'Only the claimant or current leader of the claiming crew may perform this action.')
            if action == 'start':
                if task.status not in {'assigned', 'denied'}:
                    raise HTTPException(409, 'Task must be assigned before starting.')
                task.status = 'in_progress'
                task.started_at = at
                event = 'started'
            elif action == 'complete':
                if task.status != 'in_progress':
                    raise HTTPException(409, 'Start the task before completing it.')
                task.status = 'submitted'
                task.submitted_at = at
                task.submitted_by_personnel_uid = employee.uid
                task.submission_payload = {'note': request.note}
                event = 'submitted'
            elif action == 'release':
                if task.status not in {'assigned', 'in_progress', 'denied'}:
                    raise HTTPException(409, 'Only open claimed work may be released.')
                task.status = 'draft'
                task.assigned_personnel_uid = None
                task.assigned_crew_uid = None
                task.claimed_by_personnel_uid = None
                task.claimed_at = None
                task.started_at = None
                task.submitted_at = None
                task.submitted_by_personnel_uid = None
                event = 'released'
        task.updated_at = at
        legacy._add_task_event(session, task.uid, event, user, actor_personnel_uid=actor,
                               payload={'action': action, 'before': previous, 'note': request.note,
                                        'assigned_personnel_uid': task.assigned_personnel_uid,
                                        'assigned_crew_uid': task.assigned_crew_uid})
        session.flush()
        return legacy._task_record(session, task)


@router.get('/tasks/{task_uid}/events')
def dispatch_events(task_uid: str, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        task = legacy._get_active(session, db.Task, task_uid, 'Task')
        employee = service.require_project(session, user, task.project_uid)
        member_crews = {m.crew_uid for m in service.crew_memberships(session, employee)}
        if not service.is_supervisor(user, employee) and (employee is None or (
            task.assigned_personnel_uid != employee.uid and task.assigned_crew_uid not in member_crews)):
            raise HTTPException(403, 'Task history is restricted to the claimant and supervisors.')
        return legacy._task_event_records(session, task_uid)


@router.get('/notifications')
def notifications(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    with legacy._session() as session:
        service.require_project(session, user, project_uid)
        return [service.record_dict(row) for row in session.scalars(select(wf.WorkforceNotification).where(
            wf.WorkforceNotification.project_uid == project_uid, wf.WorkforceNotification.recipient_user_uid == user.uid)
            .order_by(wf.WorkforceNotification.created_at.desc()).limit(100))]


@router.post('/notifications/{notification_uid}/read')
def mark_notification_read(notification_uid: str, user: AuthUser = Depends(current_user)):
    with legacy._session() as session, session.begin():
        row = session.get(wf.WorkforceNotification, notification_uid)
        if row is None:
            raise HTTPException(404, 'Notification was not found.')
        if row.recipient_user_uid != user.uid:
            raise HTTPException(403, 'This notice belongs to another user.')
        service.require_project(session, user, row.project_uid)
        row.read_at = row.read_at or service.now()
        return service.record_dict(row)
