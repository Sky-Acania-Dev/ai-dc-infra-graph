"""Shared workforce rules used by both legacy routes and the workforce UI."""
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.api.auth import AuthUser, UserRole
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql import workforce_models as wf


def now() -> datetime:
    return datetime.now(timezone.utc)


def linked_employee(session: Session, user: AuthUser, project_uid: str) -> db.Personnel | None:
    matches = session.scalars(select(db.Personnel).where(
        db.Personnel.user_uid == user.uid, db.Personnel.project_uid == project_uid,
        db.Personnel.active.is_(True), db.Personnel.deleted_at.is_(None),
        db.Personnel.employment_status == 'active',
    )).all()
    if len(matches) > 1:
        raise HTTPException(409, 'This account has multiple legacy employee links. An HR manager must resolve them.')
    return matches[0] if matches else None


def require_project(session: Session, user: AuthUser, project_uid: str) -> db.Personnel | None:
    if session.get(db.Project, project_uid) is None:
        raise HTTPException(404, 'Project was not found.')
    employee = linked_employee(session, user, project_uid)
    if user.role != UserRole.MANAGER and employee is None:
        raise HTTPException(403, 'An active employee account in this project is required.')
    return employee


def is_supervisor(user: AuthUser, employee: db.Personnel | None) -> bool:
    return user.role == UserRole.MANAGER or bool(employee and (
        employee.operational_role in {'site_manager', 'general_foreman'} or
        (employee.operational_role == 'lead' and employee.can_dispatch)
    ))


def require_supervisor(session: Session, user: AuthUser, project_uid: str) -> None:
    if not is_supervisor(user, require_project(session, user, project_uid)):
        raise HTTPException(403, 'Site Manager, General Foreman, or authorized Lead is required.')


def require_subject(session: Session, user: AuthUser, employee: db.Personnel) -> None:
    require_project(session, user, employee.project_uid)
    if user.role != UserRole.MANAGER and employee.user_uid != user.uid:
        raise HTTPException(403, 'Personnel history is restricted to this employee and managers.')


def require_crew_leader(session: Session, crew_uid: str) -> None:
    crew = session.get(db.Crew, crew_uid)
    if not crew or not crew.active or not session.scalar(select(db.CrewMember.personnel_uid).where(
        db.CrewMember.crew_uid == crew_uid, db.CrewMember.active.is_(True), db.CrewMember.role_in_crew == 'lead')):
        raise HTTPException(409, 'An active crew with a designated leader is required. Configure the roster first.')


def crew_memberships(session: Session, employee: db.Personnel | None):
    if employee is None:
        return []
    return session.scalars(select(db.CrewMember).where(db.CrewMember.personnel_uid == employee.uid,
                                                       db.CrewMember.active.is_(True))).all()


def leads_crew(session: Session, employee: db.Personnel | None, crew_uid: str) -> bool:
    return any(m.crew_uid == crew_uid and m.role_in_crew == 'lead' for m in crew_memberships(session, employee))


def can_review_production(user: AuthUser, employee: db.Personnel | None) -> bool:
    return user.role == UserRole.MANAGER or bool(employee and employee.operational_role in {'site_manager', 'general_foreman'})


def production_crews(session: Session, user: AuthUser, project_uid: str) -> tuple[bool, list[str], list[str]]:
    employee = require_project(session, user, project_uid)
    reviewer = can_review_production(user, employee)
    memberships = crew_memberships(session, employee)
    if reviewer:
        visible = session.scalars(select(db.Crew.uid).where(db.Crew.project_uid == project_uid, db.Crew.deleted_at.is_(None))).all()
    else:
        visible = [m.crew_uid for m in memberships]
    reportable = [m.crew_uid for m in memberships if m.role_in_crew == 'lead']
    if user.role == UserRole.MANAGER:
        reportable = visible
    return reviewer, visible, reportable


def crew_eligible(session: Session, crew_uid: str, task: db.Task) -> bool:
    crew = session.get(db.Crew, crew_uid)
    if not crew or crew.deleted_at or not crew.active or crew.project_uid != task.project_uid:
        return False
    if crew.metadata_json.get('availability') == 'unavailable':
        return False
    members = session.execute(select(db.CrewMember, db.Personnel).join(db.Personnel,
        db.Personnel.uid == db.CrewMember.personnel_uid).where(db.CrewMember.crew_uid == crew_uid,
        db.CrewMember.active.is_(True), db.Personnel.active.is_(True), db.Personnel.employment_status == 'active',
        db.Personnel.deleted_at.is_(None))).all()
    if not any(m.role_in_crew == 'lead' for m, _ in members):
        return False
    skills = {skill for _, person in members for skill in person.skills}
    return set(task.required_skills or []).issubset(skills)


def audit(session: Session, user: AuthUser, project_uid: str, entity_uid: str, action: str, **payload: Any) -> None:
    # Import lazily: the legacy tasks module calls these shared rules too.
    from backend.api.tasks import _ensure_user
    _ensure_user(session, user)
    session.add(wf.WorkforceAudit(project_uid=project_uid, entity_uid=entity_uid,
                                 action=action, actor_user_uid=user.uid, payload=payload))


def employment_snapshot(session: Session, employee: db.Personnel, user: AuthUser) -> None:
    from backend.api.tasks import _ensure_user
    _ensure_user(session, user)
    session.add(wf.EmploymentHistory(personnel_uid=employee.uid, recorded_by=user.uid, snapshot={
        'employment_status': employee.employment_status, 'active': employee.active,
        'project_uid': employee.project_uid,
        'company': employee.company, 'trade': employee.trade,
        'operational_role': employee.operational_role, 'can_dispatch': employee.can_dispatch,
    }))


def end_inactive_memberships(session: Session, employee: db.Personnel, user: AuthUser) -> None:
    if employee.active and employee.employment_status == 'active':
        return
    members = session.scalars(select(db.CrewMember).where(db.CrewMember.personnel_uid == employee.uid,
                                                         db.CrewMember.active.is_(True)).order_by(db.CrewMember.crew_uid)).all()
    for member in members:
        set_membership(session, member.crew_uid, employee.uid, member.role_in_crew, False, user)


def set_membership(session: Session, crew_uid: str, personnel_uid: str, role: str, active: bool,
                   user: AuthUser, effective_at: datetime | None = None) -> db.CrewMember:
    """Serialize all roster writes on the crew; close a version before opening another.

    Current CrewMember rows are a compatibility projection, never the history source.
    Effective changes support now or a past timestamp, never future scheduling.
    """
    from backend.api.tasks import _ensure_user
    _ensure_user(session, user)
    crew = session.scalar(select(db.Crew).where(db.Crew.uid == crew_uid, db.Crew.deleted_at.is_(None)).with_for_update())
    employee = session.get(db.Personnel, personnel_uid)
    if crew is None or employee is None or employee.deleted_at is not None:
        raise HTTPException(404, 'Crew or employee was not found.')
    if employee.project_uid != crew.project_uid:
        raise HTTPException(422, 'Crew and employee must belong to the same project.')
    if role not in {'lead', 'assistant_lead', 'foreman', 'member'}:
        raise HTTPException(422, 'Unsupported crew role.')
    at = effective_at or now()
    if at.tzinfo is None or at > now():
        raise HTTPException(422, 'Membership effective date must include a timezone and cannot be in the future.')
    if active and (not employee.active or employee.employment_status != 'active'):
        raise HTTPException(409, 'Only active employees can join a crew.')
    member = session.get(db.CrewMember, (crew_uid, personnel_uid))
    if member and member.active == active and member.role_in_crew == role:
        return member
    if member and member.active and member.role_in_crew == 'lead' and (not active or role != 'lead'):
        raise HTTPException(409, 'Assign a replacement leader before removing or demoting the current leader.')
    if active and role == 'lead':
        old_lead = session.scalar(select(db.CrewMember).where(
            db.CrewMember.crew_uid == crew_uid, db.CrewMember.active.is_(True), db.CrewMember.role_in_crew == 'lead'))
        if old_lead and old_lead.personnel_uid != personnel_uid:
            _version_membership(session, old_lead, 'assistant_lead', True, at, user)
            session.flush()  # release partial unique index before promoting replacement
    if member is None:
        member = db.CrewMember(crew_uid=crew_uid, personnel_uid=personnel_uid, active=False, role_in_crew='member')
        session.add(member)
    _version_membership(session, member, role, active, at, user)
    crew.updated_at = now()
    audit(session, user, crew.project_uid, crew_uid, 'membership_changed', personnel_uid=personnel_uid,
          role=role, active=active, effective_at=at.isoformat())
    return member


def _version_membership(session: Session, member: db.CrewMember, role: str, active: bool,
                        at: datetime, user: AuthUser) -> None:
    current = session.scalar(select(wf.MembershipHistory).where(
        wf.MembershipHistory.crew_uid == member.crew_uid,
        wf.MembershipHistory.personnel_uid == member.personnel_uid, wf.MembershipHistory.ended_at.is_(None)))
    if current:
        if at < current.effective_at:
            raise HTTPException(409, 'Effective date precedes the current membership version.')
        current.ended_at = at
        session.flush()
    member.role_in_crew = role
    member.active = active
    if active:
        session.add(wf.MembershipHistory(crew_uid=member.crew_uid, personnel_uid=member.personnel_uid,
                    role_in_crew=role, effective_at=at, recorded_by=user.uid))


def eligible(employee: db.Personnel | None, task: db.Task) -> bool:
    return bool(employee and employee.active and employee.employment_status == 'active'
                and employee.project_uid == task.project_uid
                and set(task.required_skills or []).issubset(employee.skills or []))


def production_rates(reported: Decimal, accepted: Decimal | None, hours: Decimal) -> dict[str, Decimal | None]:
    if hours <= 0 or reported < 0 or (accepted is not None and not Decimal(0) <= accepted <= reported):
        raise ValueError('Invalid production quantities or labor-hours.')
    return {'reported_rate': reported / hours, 'accepted_rate': None if accepted is None else accepted / hours}


def record_dict(row: Any, *exclude: str) -> dict[str, Any]:
    return {c.key: getattr(row, c.key) for c in row.__table__.columns if c.key not in exclude}


def public_employee(row: db.Personnel, user: AuthUser) -> dict[str, Any]:
    result = record_dict(row, 'dossier', 'metadata_json', 'email', 'phone', 'qualifications', 'deleted_at')
    # Qualifications may contain certificate identifiers; only HR and the employee see them.
    if user.role == UserRole.MANAGER or row.user_uid == user.uid:
        result.update(email=row.email, phone=row.phone, qualifications=row.qualifications)
    if user.role == UserRole.MANAGER:
        result['dossier'] = row.dossier
    return result
