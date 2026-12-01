import os
import unittest
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from pydantic import ValidationError

from backend.api.auth import AuthUser, UserRole, current_user
from backend.api.tasks import _personnel_record
from backend.persistence.postgresql.models import Personnel, Task
from backend.schemas.workforce import DeploymentRequest, ProductionRequest, ReviewRequest, ShiftRequest
from backend.services.workforce import eligible, is_supervisor, production_rates, public_employee


class WorkforceRulesTests(unittest.TestCase):
    def setUp(self):
        self.employee = Personnel(uid='p', employee_uuid=uuid4(), employee_uid='EMP-001', project_uid='P',
            user_uid='worker', display_name='Worker', active=True, employment_status='active', trade='fiber', company='Co',
            email='private@example.com', phone='555-1234', metadata_json={'private': 'legacy'}, dossier={'notes': 'HR'},
            skills=['patching'], qualifications=[{'certificate': 'private'}], operational_role='worker', can_dispatch=False)
        self.worker = AuthUser(uid='worker', display_name='Worker', role=UserRole.VIEWER)
        self.other = AuthUser(uid='other', display_name='Other', role=UserRole.EDITOR)
        self.manager = AuthUser(uid='manager', display_name='HR', role=UserRole.MANAGER)

    def test_rates_keep_reported_and_accepted_distinct(self):
        self.assertEqual(production_rates(Decimal(100), Decimal(80), Decimal(32)),
                         {'reported_rate': Decimal('3.125'), 'accepted_rate': Decimal('2.5')})
        self.assertIsNone(production_rates(Decimal(10), None, Decimal(2))['accepted_rate'])
        for values in [(10, 11, 2), (10, -1, 2), (10, 0, 0), (-1, 0, 1)]:
            with self.assertRaises(ValueError):
                production_rates(*(Decimal(v) for v in values))

    def test_public_and_nested_legacy_records_redact_private_fields(self):
        public = public_employee(self.employee, self.other)
        for field in ('email', 'phone', 'dossier', 'qualifications', 'metadata_json'):
            self.assertNotIn(field, public)
        legacy = _personnel_record(self.employee)
        self.assertIsNone(legacy.email)
        self.assertEqual(legacy.metadata_json, {})
        self.assertEqual(public_employee(self.employee, self.worker)['email'], 'private@example.com')
        self.assertNotIn('dossier', public_employee(self.employee, self.worker))
        self.assertEqual(public_employee(self.employee, self.manager)['dossier'], {'notes': 'HR'})

    def test_skill_and_project_eligibility(self):
        task = Task(project_uid='P', required_skills=['patching'])
        self.assertTrue(eligible(self.employee, task))
        task.required_skills = ['patching', 'rack_dressing']
        self.assertFalse(eligible(self.employee, task))
        task.required_skills = []
        task.project_uid = 'OTHER'
        self.assertFalse(eligible(self.employee, task))
        task.project_uid = 'P'
        self.employee.employment_status = 'leave'
        self.assertFalse(eligible(self.employee, task))

    def test_leads_need_explicit_dispatch_permission(self):
        self.employee.operational_role = 'lead'
        self.assertFalse(is_supervisor(self.worker, self.employee))
        self.employee.can_dispatch = True
        self.assertTrue(is_supervisor(self.worker, self.employee))
        self.employee.can_dispatch = False
        self.employee.operational_role = 'general_foreman'
        self.assertTrue(is_supervisor(self.worker, self.employee))

    def test_request_validation_rejects_invalid_hours_and_periods(self):
        with self.assertRaises(ValidationError):
            ProductionRequest(crew_uid='c', task_type='patching', work_area_uid='r', work_date='2026-10-28',
                              reported_quantity=10, labor_hours=0)
        with self.assertRaises(ValidationError):
            DeploymentRequest(crew_uid='c', personnel_uid='p', work_area_uid='r', effective_at=datetime.now(timezone.utc))
        with self.assertRaises(ValidationError):
            DeploymentRequest(crew_uid='c', work_area_uid='r', effective_at=datetime.now())
        self.assertEqual(ShiftRequest(name='Night', start_time='19:00', end_time='07:00', timezone='America/Chicago').end_time, '07:00')
        with self.assertRaises(ValidationError):
            ShiftRequest(name='Bad', start_time='25:00', end_time='07:00')

    def test_proxy_mode_fails_closed_on_missing_or_invalid_credentials(self):
        with patch.dict(os.environ, {'AUTH_MODE': 'trusted_proxy', 'AUTH_PROXY_SECRET': 'test-secret'}):
            for token in (None, '', 'wrong'):
                with self.assertRaises(HTTPException) as result:
                    current_user(x_user_uid='dev', x_user_role='manager', x_auth_token=token)
                self.assertEqual(result.exception.status_code, 401)

    def test_production_modification_and_denial_require_meaningful_reasons(self):
        for decision in ['modify', 'deny']:
            with self.assertRaises(ValidationError):
                ReviewRequest(decision=decision, note='  ')
        with self.assertRaises(ValidationError):
            ReviewRequest(decision='accept', adjusted_labor_hours=8)
        self.assertEqual(ReviewRequest(decision='deny', note='Missing evidence.').decision, 'deny')


if __name__ == '__main__':
    unittest.main()
