from datetime import date, datetime, time
from decimal import Decimal
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, Field, field_validator, model_validator


class EmployeeUpdate(BaseModel):
    project_uid: str | None = None
    display_name: str | None = Field(default=None, min_length=1, max_length=200)
    email: str | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, max_length=80)
    trade: str | None = None
    company: str | None = None
    employment_status: Literal['active', 'leave', 'inactive', 'terminated'] | None = None
    skills: list[str] | None = None
    qualifications: list[dict[str, Any]] | None = None
    dossier: dict[str, Any] | None = None
    operational_role: Literal['worker', 'lead', 'general_foreman', 'site_manager'] | None = None
    can_dispatch: bool | None = None
    user_uid: str | None = None


class MembershipRequest(BaseModel):
    role: Literal['lead', 'assistant_lead', 'foreman', 'member'] = 'member'
    active: bool = True
    effective_at: datetime | None = None


class DefinitionRequest(BaseModel):
    uid: str = Field(pattern=r'^[a-z][a-z0-9_]{0,79}$')
    name: str = Field(min_length=1, max_length=200)
    responsibilities: list[str] = Field(min_length=1)
    required_skills: list[str] = Field(default_factory=list)
    unit: str = Field(default='items', min_length=1, max_length=40)
    active: bool = True


class ShiftRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    start_time: str
    end_time: str
    timezone: str = 'America/Chicago'

    @field_validator('start_time', 'end_time')
    @classmethod
    def valid_time(cls, value: str) -> str:
        parsed = time.fromisoformat(value)
        if parsed.tzinfo:
            raise ValueError('Use a local time without a timezone offset.')
        return parsed.strftime('%H:%M')

    @field_validator('timezone')
    @classmethod
    def valid_zone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError('Use an IANA timezone.') from exc
        return value


class DeploymentRequest(BaseModel):
    crew_uid: str | None = None
    personnel_uid: str | None = None
    work_area_uid: str
    shift_uid: str | None = None
    effective_at: datetime
    ended_at: datetime | None = None
    note: str = ''

    @model_validator(mode='after')
    def valid_period(self):
        if bool(self.crew_uid) == bool(self.personnel_uid):
            raise ValueError('Select exactly one crew or flexible employee.')
        if self.effective_at.tzinfo is None or (self.ended_at and self.ended_at.tzinfo is None):
            raise ValueError('Deployment dates require timezone offsets.')
        if self.ended_at and self.ended_at <= self.effective_at:
            raise ValueError('End must follow the effective date.')
        return self


class ProductionRequest(BaseModel):
    crew_uid: str
    task_type: str
    task_uid: str | None = None
    work_area_uid: str
    work_date: date
    reported_quantity: Decimal = Field(ge=0, max_digits=16, decimal_places=3, allow_inf_nan=False)
    labor_hours: Decimal = Field(gt=0, max_digits=16, decimal_places=3, allow_inf_nan=False)
    note: str = ''


class ReviewRequest(BaseModel):
    decision: Literal['accept', 'modify', 'deny'] = 'accept'
    accepted_quantity: Decimal | None = Field(default=None, ge=0, max_digits=16, decimal_places=3, allow_inf_nan=False)
    adjusted_reported_quantity: Decimal | None = Field(default=None, ge=0, max_digits=16, decimal_places=3, allow_inf_nan=False)
    adjusted_labor_hours: Decimal | None = Field(default=None, gt=0, max_digits=16, decimal_places=3, allow_inf_nan=False)
    note: str = ''

    @model_validator(mode='after')
    def valid_decision(self):
        if self.decision in {'modify', 'deny'} and not self.note.strip():
            raise ValueError('A reason is required when modifying or denying a report.')
        if self.decision != 'modify' and (self.adjusted_reported_quantity is not None or self.adjusted_labor_hours is not None):
            raise ValueError('Report corrections require the modify decision.')
        return self


class AttendanceRequest(BaseModel):
    personnel_uid: str
    crew_uid: str | None = None
    task_uid: str | None = None
    work_area_uid: str
    work_date: date
    labor_hours: Decimal = Field(gt=0, le=24, decimal_places=3, allow_inf_nan=False)


class DispatchRequest(BaseModel):
    action: Literal['publish', 'claim', 'start', 'complete', 'release', 'reassign', 'verify', 'reject', 'cancel']
    personnel_uid: str | None = None
    crew_uid: str | None = None
    note: str = ''


class RecruitRequest(BaseModel):
    personnel_uid: str


class CrewAvailabilityRequest(BaseModel):
    availability: Literal['available', 'unavailable']
    reason: str = ''
