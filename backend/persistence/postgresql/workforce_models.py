"""Workforce history and configuration; Personnel, Crew and Task remain canonical."""
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import uuid4

from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Numeric, Text, UniqueConstraint, func, text
from sqlalchemy.orm import Mapped, mapped_column

from backend.persistence.postgresql.models import Base, jsonb_dict, jsonb_list


def uid_column():
    return mapped_column(Text, primary_key=True, default=lambda: str(uuid4()))


class TaskDefinition(Base):
    __tablename__ = "task_definitions"
    uid: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    responsibilities: Mapped[list[str]] = jsonb_list()
    unit: Mapped[str] = mapped_column(Text, nullable=False, server_default="items")
    required_skills: Mapped[list[str]] = jsonb_list()
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")


class MembershipHistory(Base):
    __tablename__ = "crew_membership_history"
    __table_args__ = (
        CheckConstraint("ended_at IS NULL OR ended_at >= effective_at", name="ck_membership_dates"),
        Index("ix_membership_employee_dates", "personnel_uid", "effective_at"),
        Index("uq_membership_open", "crew_uid", "personnel_uid", unique=True, postgresql_where=text("ended_at IS NULL")),
    )
    uid: Mapped[str] = uid_column()
    crew_uid: Mapped[str] = mapped_column(ForeignKey("crews.uid"), nullable=False)
    personnel_uid: Mapped[str] = mapped_column(ForeignKey("personnel.uid"), nullable=False)
    role_in_crew: Mapped[str] = mapped_column(Text, nullable=False)
    effective_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    recorded_by: Mapped[str | None] = mapped_column(ForeignKey("users.uid"))


class EmploymentHistory(Base):
    __tablename__ = "employment_history"
    uid: Mapped[str] = uid_column()
    personnel_uid: Mapped[str] = mapped_column(ForeignKey("personnel.uid"), nullable=False, index=True)
    effective_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    snapshot: Mapped[dict[str, Any]] = jsonb_dict()
    recorded_by: Mapped[str | None] = mapped_column(ForeignKey("users.uid"))


class WorkShift(Base):
    __tablename__ = "work_shifts"
    __table_args__ = (UniqueConstraint("project_uid", "name", name="uq_shift_project_name"),)
    uid: Mapped[str] = uid_column()
    project_uid: Mapped[str] = mapped_column(ForeignKey("projects.uid"), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    start_time: Mapped[str] = mapped_column(Text, nullable=False)
    end_time: Mapped[str] = mapped_column(Text, nullable=False)
    timezone: Mapped[str] = mapped_column(Text, nullable=False)


class CrewDeployment(Base):
    __tablename__ = "crew_deployments"
    __table_args__ = (
        CheckConstraint("(crew_uid IS NOT NULL) <> (personnel_uid IS NOT NULL)", name="ck_deployment_subject"),
        CheckConstraint("ended_at IS NULL OR ended_at > effective_at", name="ck_deployment_dates"),
        Index("ix_deployment_project_dates", "project_uid", "effective_at"),
    )
    uid: Mapped[str] = uid_column()
    project_uid: Mapped[str] = mapped_column(ForeignKey("projects.uid"), nullable=False)
    crew_uid: Mapped[str | None] = mapped_column(ForeignKey("crews.uid"))
    personnel_uid: Mapped[str | None] = mapped_column(ForeignKey("personnel.uid"))
    work_area_uid: Mapped[str] = mapped_column(ForeignKey("rooms.uid"), nullable=False)
    shift_uid: Mapped[str | None] = mapped_column(ForeignKey("work_shifts.uid"))
    effective_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    note: Mapped[str] = mapped_column(Text, nullable=False, server_default="")


class Attendance(Base):
    __tablename__ = "workforce_attendance"
    __table_args__ = (
        CheckConstraint("labor_hours > 0 AND labor_hours <= 24", name="ck_attendance_hours"),
        Index("ix_attendance_employee_date", "personnel_uid", "work_date"),
    )
    uid: Mapped[str] = uid_column()
    project_uid: Mapped[str] = mapped_column(ForeignKey("projects.uid"), nullable=False)
    personnel_uid: Mapped[str] = mapped_column(ForeignKey("personnel.uid"), nullable=False)
    crew_uid: Mapped[str | None] = mapped_column(ForeignKey("crews.uid"))
    task_uid: Mapped[str | None] = mapped_column(ForeignKey("tasks.uid"))
    work_area_uid: Mapped[str] = mapped_column(ForeignKey("rooms.uid"), nullable=False)
    work_date: Mapped[date] = mapped_column(Date, nullable=False)
    labor_hours: Mapped[Decimal] = mapped_column(Numeric(12, 3), nullable=False)
    verified_by: Mapped[str] = mapped_column(ForeignKey("users.uid"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ProductionRecord(Base):
    __tablename__ = "crew_production"
    __table_args__ = (
        CheckConstraint("reported_quantity >= 0 AND labor_hours > 0", name="ck_production_values"),
        Index("ix_production_project_date", "project_uid", "work_date"),
    )
    uid: Mapped[str] = uid_column()
    project_uid: Mapped[str] = mapped_column(ForeignKey("projects.uid"), nullable=False)
    crew_uid: Mapped[str] = mapped_column(ForeignKey("crews.uid"), nullable=False)
    task_type: Mapped[str] = mapped_column(ForeignKey("task_definitions.uid"), nullable=False)
    task_uid: Mapped[str | None] = mapped_column(ForeignKey("tasks.uid"))
    work_area_uid: Mapped[str] = mapped_column(ForeignKey("rooms.uid"), nullable=False)
    work_date: Mapped[date] = mapped_column(Date, nullable=False)
    reported_quantity: Mapped[Decimal] = mapped_column(Numeric(16, 3), nullable=False)
    labor_hours: Mapped[Decimal] = mapped_column(Numeric(16, 3), nullable=False)
    unit: Mapped[str] = mapped_column(Text, nullable=False)
    definition_snapshot: Mapped[dict[str, Any]] = jsonb_dict()
    note: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    reported_by: Mapped[str] = mapped_column(ForeignKey("users.uid"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ProductionReview(Base):
    __tablename__ = "production_reviews"
    __table_args__ = (
        CheckConstraint("decision in ('accept','modify','deny')", name="ck_production_review_decision"),
        CheckConstraint("accepted_quantity >= 0 AND (adjusted_reported_quantity IS NULL OR adjusted_reported_quantity >= 0) AND (adjusted_labor_hours IS NULL OR adjusted_labor_hours > 0)", name="ck_production_review_values"),
    )
    uid: Mapped[str] = uid_column()
    production_uid: Mapped[str] = mapped_column(ForeignKey("crew_production.uid"), nullable=False, index=True)
    accepted_quantity: Mapped[Decimal] = mapped_column(Numeric(16, 3), nullable=False)
    decision: Mapped[str] = mapped_column(Text, nullable=False, server_default="accept")
    adjusted_reported_quantity: Mapped[Decimal | None] = mapped_column(Numeric(16, 3))
    adjusted_labor_hours: Mapped[Decimal | None] = mapped_column(Numeric(16, 3))
    note: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    reviewed_by: Mapped[str] = mapped_column(ForeignKey("users.uid"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class WorkforceAudit(Base):
    __tablename__ = "workforce_audit"
    uid: Mapped[str] = uid_column()
    project_uid: Mapped[str] = mapped_column(ForeignKey("projects.uid"), nullable=False, index=True)
    entity_uid: Mapped[str] = mapped_column(Text, nullable=False)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    actor_user_uid: Mapped[str] = mapped_column(ForeignKey("users.uid"), nullable=False)
    payload: Mapped[dict[str, Any]] = jsonb_dict()
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class WorkforceNotification(Base):
    __tablename__ = "workforce_notifications"
    __table_args__ = (Index('ix_workforce_notifications_inbox', 'recipient_user_uid', 'project_uid', 'created_at'),)
    uid: Mapped[str] = uid_column()
    project_uid: Mapped[str] = mapped_column(ForeignKey('projects.uid'), nullable=False)
    recipient_user_uid: Mapped[str] = mapped_column(ForeignKey('users.uid'), nullable=False)
    actor_user_uid: Mapped[str] = mapped_column(ForeignKey('users.uid'), nullable=False)
    production_uid: Mapped[str] = mapped_column(ForeignKey('crew_production.uid'), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
