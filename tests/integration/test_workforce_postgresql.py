"""Real PostgreSQL tests, always using a disposable schema; no production rows are changed.

RUN_WORKFORCE_POSTGRESQL_TESTS=1 DATABASE_URL=postgresql+psycopg://... python -m unittest tests.integration.test_workforce_postgresql
"""
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from alembic import command
from alembic.config import Config
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker

from backend.api import tasks as legacy, workforce as api
from backend.api.auth import AuthUser, UserRole, current_user
from backend.main import app
from backend.persistence.postgresql import models as db, workforce_models as wf
from backend.persistence.postgresql.config import database_url
from backend.schemas.workforce import AttendanceRequest, CrewAvailabilityRequest, DeploymentRequest, DispatchRequest, EmployeeUpdate, MembershipRequest, ProductionRequest, RecruitRequest, ReviewRequest
from backend.services import workforce as service


@unittest.skipUnless(os.environ.get('RUN_WORKFORCE_POSTGRESQL_TESTS') == '1', 'set RUN_WORKFORCE_POSTGRESQL_TESTS=1')
class WorkforcePostgreSQLTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = 'workforce_test_' + uuid4().hex
        cls.bootstrap = create_engine(database_url())
        with cls.bootstrap.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA {cls.schema}'))
        cls.engine = create_engine(database_url(), connect_args={'options': f'-csearch_path={cls.schema}'})
        cls.addClassCleanup(cls.cleanup_schema)
        cls.factory = sessionmaker(bind=cls.engine, expire_on_commit=False)
        cls.config = Config('alembic.ini')
        with cls.engine.connect() as connection:
            cls.config.attributes['connection'] = connection
            command.upgrade(cls.config, '3a7c0d9e5f21')
            connection.execute(text("INSERT INTO projects(uid) VALUES ('LEGACY')"))
            connection.execute(text("INSERT INTO personnel(uid,project_uid,employee_uid,display_name) VALUES ('legacy-person','LEGACY','LEGACY-1','Legacy'), ('legacy-person-2','LEGACY','LEGACY-2','Legacy 2')"))
            connection.execute(text("INSERT INTO crews(uid,project_uid,name) VALUES ('legacy-crew','LEGACY','Legacy crew')"))
            connection.execute(text("INSERT INTO crew_members(crew_uid,personnel_uid,role_in_crew) VALUES ('legacy-crew','legacy-person','lead'),('legacy-crew','legacy-person-2','lead')"))
            connection.execute(text("INSERT INTO tasks(uid,project_uid,title,task_type) VALUES ('legacy-task','LEGACY','Legacy work','cable_pull')"))
            connection.commit()
            command.upgrade(cls.config, 'head')
            connection.commit()

    @classmethod
    def cleanup_schema(cls):
        cls.engine.dispose()
        with cls.bootstrap.begin() as connection:
            assert cls.schema.startswith('workforce_test_') and len(cls.schema) == len('workforce_test_') + 32
            connection.execute(text(f'DROP SCHEMA {cls.schema} CASCADE'))
        cls.bootstrap.dispose()

    def setUp(self):
        self.project = 'P-' + uuid4().hex[:12]
        self.manager = AuthUser(uid='manager-' + self.project, display_name='Manager', role=UserRole.MANAGER)
        self.reviewer = AuthUser(uid='reviewer-' + self.project, display_name='Reviewer', role=UserRole.MANAGER)
        self.workers = [AuthUser(uid=f'worker-{i}-{self.project}', display_name=f'Worker {i}', role=UserRole.VIEWER) for i in range(2)]
        self.people = ['person-' + u.uid for u in self.workers]
        self.area = self.project + ':A:DH1'
        with self.factory.begin() as session:
            session.add(db.Project(uid=self.project))
            session.flush()
            session.add(db.Building(uid=self.project + ':A', project_uid=self.project, building_id='A'))
            session.flush()
            session.add(db.Room(uid=self.area, project_uid=self.project, building_uid=self.project + ':A', room_id='DH1'))
            for user in [self.manager, self.reviewer] + self.workers:
                session.add(db.User(uid=user.uid, display_name=user.display_name, role=user.role.value))
            session.flush()
            for uid, user in zip(self.people, self.workers):
                session.add(db.Personnel(uid=uid, project_uid=self.project, employee_uid=uid, display_name=user.display_name,
                    user_uid=user.uid, skills=['patching'], email='private@example.com', phone='private', dossier={'notes': 'confidential'}))
        self.patch = patch.object(legacy, '_session', self.factory)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.env = patch.dict(os.environ, {'TOPOLOGY_STORAGE_BACKEND': 'postgresql'})
        self.env.start()
        self.addCleanup(self.env.stop)

    def crew(self):
        return legacy.create_crew(legacy.CreateCrewRequest(project_uid=self.project, name='Crew ' + uuid4().hex[:8],
            leader_personnel_uid=self.people[0]), user=self.manager)

    def task(self):
        task = legacy.create_task(legacy.CreateTaskRequest(project_uid=self.project, title='Patch rack', task_type='cable_termination',
            is_flexible=True, work_area_uid=self.area, required_skills=['patching']), user=self.manager)
        api.dispatch(task.uid, DispatchRequest(action='publish'), user=self.manager)
        return task

    def test_migration_preserves_legacy_ids_and_backfills_history(self):
        with self.factory() as session:
            person = session.get(db.Personnel, 'legacy-person')
            self.assertEqual(person.employee_uid, 'LEGACY-1')
            self.assertIsNotNone(person.employee_uuid)
            self.assertEqual(session.get(db.Task, 'legacy-task').task_type, 'cable_pull')
            leads = session.scalars(select(db.CrewMember).where(db.CrewMember.crew_uid == 'legacy-crew', db.CrewMember.role_in_crew == 'lead')).all()
            self.assertEqual(len(leads), 1)
            history = session.scalars(select(wf.MembershipHistory).where(wf.MembershipHistory.crew_uid == 'legacy-crew')).all()
            self.assertEqual(len(history), 3)  # both original leads plus the normalized assistant
            self.assertEqual(len([h for h in history if h.ended_at is None]), 2)

    def test_membership_changes_close_versions_and_preserve_leadership(self):
        crew = self.crew()
        api.membership(crew.uid, self.people[1], MembershipRequest(role='member'), user=self.manager)
        api.membership(crew.uid, self.people[1], MembershipRequest(role='lead'), user=self.manager)
        with self.factory() as session:
            original = session.get(db.CrewMember, (crew.uid, self.people[0]))
            self.assertEqual(original.role_in_crew, 'assistant_lead')
            versions = session.scalars(select(wf.MembershipHistory).where(wf.MembershipHistory.crew_uid == crew.uid)).all()
            self.assertEqual(len(versions), 4)
            self.assertEqual(len([v for v in versions if v.ended_at is None and v.role_in_crew == 'lead']), 1)
        with self.assertRaises(HTTPException) as error:
            api.membership(crew.uid, self.people[1], MembershipRequest(active=False), user=self.manager)
        self.assertEqual(error.exception.status_code, 409)
        api.membership(crew.uid, self.people[0], MembershipRequest(role='assistant_lead', active=False), user=self.manager)
        with self.factory() as session:
            self.assertFalse(session.get(db.CrewMember, (crew.uid, self.people[0])).active)
            self.assertEqual(session.scalar(select(func.count()).select_from(wf.MembershipHistory).where(
                wf.MembershipHistory.personnel_uid == self.people[0], wf.MembershipHistory.ended_at.is_(None))), 0)
        history = api.employee_history(self.people[0], user=self.workers[0])
        self.assertEqual([h['role_in_crew'] for h in history['leadership']], ['lead', 'assistant_lead'])

    def test_two_workers_racing_can_only_create_one_claim(self):
        task = self.task()
        barrier = Barrier(2)
        def claim(user):
            barrier.wait(timeout=10)
            try:
                result = api.dispatch(task.uid, DispatchRequest(action='claim'), user=user)
                return (200, result.assigned_personnel_uid)
            except HTTPException as exc:
                return (exc.status_code, None)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(claim, self.workers))
        self.assertEqual(sorted(code for code, _ in results), [200, 409])
        winner = next(person for code, person in results if code == 200)
        with self.factory() as session:
            self.assertEqual(session.get(db.Task, task.uid).assigned_personnel_uid, winner)
            self.assertEqual(session.scalar(select(func.count()).select_from(db.TaskEvent).where(
                db.TaskEvent.task_uid == task.uid, db.TaskEvent.event_type == 'claimed')), 1)

    def test_locked_task_returns_conflict_and_does_not_claim(self):
        task = self.task()
        with self.factory.begin() as session:
            session.execute(select(db.Task).where(db.Task.uid == task.uid).with_for_update())
            with self.assertRaises(HTTPException) as error:
                api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[0])
            self.assertEqual(error.exception.status_code, 409)
        with self.factory() as session:
            self.assertIsNone(session.get(db.Task, task.uid).assigned_personnel_uid)

    def test_uuid_is_immutable_in_postgresql(self):
        with self.factory() as session:
            before = session.get(db.Personnel, self.people[0]).employee_uuid
        with self.assertRaises(DBAPIError), self.factory.begin() as session:
            session.execute(text('UPDATE personnel SET employee_uuid=:uuid WHERE uid=:uid'), {'uuid': uuid4(), 'uid': self.people[0]})
        with self.factory() as session:
            self.assertEqual(session.get(db.Personnel, self.people[0]).employee_uuid, before)

    def test_populated_downgrade_is_rejected_without_removing_data(self):
        task = self.task()
        config = Config('alembic.ini')
        with self.engine.connect() as connection:
            config.attributes['connection'] = connection
            with self.assertRaises(DBAPIError):
                command.downgrade(config, '3a7c0d9e5f21')
        with self.factory() as session:
            self.assertIsNotNone(session.get(db.Task, task.uid))
            self.assertEqual(session.scalar(text('SELECT version_num FROM alembic_version')), 'b42a91d6e8f0')

    def test_authorized_lead_with_viewer_role_can_publish_and_verify(self):
        request = legacy.CreateTaskRequest(project_uid=self.project, title='Lead dispatch', task_type='inspection',
                                          is_flexible=True, work_area_uid=self.area)
        with self.assertRaises(HTTPException) as error:
            legacy.create_task(request, user=self.workers[0])
        self.assertEqual(error.exception.status_code, 403)
        api.update_employee(self.people[0], EmployeeUpdate(operational_role='lead', can_dispatch=True), user=self.manager)
        task = legacy.create_task(request, user=self.workers[0])
        api.dispatch(task.uid, DispatchRequest(action='publish'), user=self.workers[0])
        api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[1])
        api.dispatch(task.uid, DispatchRequest(action='start'), user=self.workers[1])
        api.dispatch(task.uid, DispatchRequest(action='complete'), user=self.workers[1])
        verified = api.dispatch(task.uid, DispatchRequest(action='verify'), user=self.workers[0])
        self.assertEqual(verified.status, 'approved')

    def test_concurrent_roster_promotions_keep_one_leader(self):
        crew = self.crew()
        api.membership(crew.uid, self.people[1], MembershipRequest(role='member'), user=self.manager)
        barrier = Barrier(2)
        def promote(person):
            barrier.wait(timeout=10)
            return api.membership(crew.uid, person, MembershipRequest(role='lead'), user=self.manager)
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(promote, self.people))
        with self.factory() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(db.CrewMember).where(
                db.CrewMember.crew_uid == crew.uid, db.CrewMember.active.is_(True), db.CrewMember.role_in_crew == 'lead')), 1)
            self.assertEqual(session.scalar(select(func.count()).select_from(wf.MembershipHistory).where(
                wf.MembershipHistory.crew_uid == crew.uid, wf.MembershipHistory.ended_at.is_(None), wf.MembershipHistory.role_in_crew == 'lead')), 1)

    def test_dispatch_lifecycle_release_reassignment_and_verification(self):
        task = self.task()
        api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[0])
        with self.assertRaises(HTTPException):
            api.dispatch(task.uid, DispatchRequest(action='complete'), user=self.workers[0])
        api.dispatch(task.uid, DispatchRequest(action='start'), user=self.workers[0])
        api.dispatch(task.uid, DispatchRequest(action='release'), user=self.workers[0])
        self.assertIn(task.uid, [t.uid for t in api.task_pool(self.project, user=self.workers[1])])
        api.dispatch(task.uid, DispatchRequest(action='reassign', personnel_uid=self.people[1], note='Coverage'), user=self.manager)
        with self.assertRaises(HTTPException):
            api.dispatch(task.uid, DispatchRequest(action='start'), user=self.workers[0])
        api.dispatch(task.uid, DispatchRequest(action='start'), user=self.workers[1])
        completed = api.dispatch(task.uid, DispatchRequest(action='complete', note='Done'), user=self.workers[1])
        self.assertEqual(completed.status, 'submitted')
        self.assertIsNotNone(completed.submitted_at)
        approved = api.dispatch(task.uid, DispatchRequest(action='verify', note='Checked'), user=self.manager)
        self.assertEqual(approved.status, 'approved')
        self.assertIsNotNone(approved.reviewed_at)
        self.assertIn('released', [e.event_type for e in api.dispatch_events(task.uid, user=self.manager)])
        first_history = api.employee_history(self.people[0], user=self.workers[0])
        self.assertFalse(next(t for t in first_history['individual_tasks'] if t['uid'] == task.uid)['verified'])
        second_history = api.employee_history(self.people[1], user=self.workers[1])
        self.assertTrue(next(t for t in second_history['individual_tasks'] if t['uid'] == task.uid)['verified'])
        with self.assertRaises(HTTPException):
            api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[0])

    def test_legacy_mutation_routes_cannot_bypass_dispatch(self):
        task = self.task()
        for operation in [
            lambda: legacy.assign_task(task.uid, legacy.AssignTaskRequest(assigned_personnel_uid=self.people[0]), user=self.manager),
            lambda: legacy.update_task_status(task.uid, legacy.UpdateTaskStatusRequest(status='cancelled'), user=self.manager),
        ]:
            with self.assertRaises(HTTPException) as error:
                operation()
            self.assertEqual(error.exception.status_code, 409)

    def test_production_is_weighted_and_qc_is_append_only(self):
        crew = self.crew()
        ids = []
        for quantity, hours in [(100, 32), (50, 8)]:
            row = api.create_production(ProductionRequest(crew_uid=crew.uid, task_type='cable_pull', work_area_uid=self.area,
                work_date='2026-10-28', reported_quantity=quantity, labor_hours=hours), self.project, user=self.manager)
            ids.append(row['uid'])
        with self.assertRaises(HTTPException):
            api.review_production(ids[0], ReviewRequest(accepted_quantity=80, note='Self approval'), user=self.manager)
        api.review_production(ids[0], ReviewRequest(accepted_quantity=80, note='Initial QC'), user=self.reviewer)
        api.review_production(ids[0], ReviewRequest(accepted_quantity=90, note='QC correction'), user=self.reviewer)
        with self.assertRaises(HTTPException) as error:
            api.review_production(ids[1], ReviewRequest(accepted_quantity=51, note='Invalid'), user=self.reviewer)
        self.assertEqual(error.exception.status_code, 422)
        summary = api.production_summary(self.project, user=self.manager)[0]
        self.assertEqual(summary['reported_rate'], Decimal('3.75'))
        self.assertEqual(summary['accepted_rate'], Decimal('2.25'))
        self.assertEqual(summary['pending_qc_records'], 1)
        with self.factory() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(wf.ProductionReview).where(
                wf.ProductionReview.production_uid == ids[0])), 2)
            self.assertEqual(session.get(wf.ProductionRecord, ids[0]).reported_quantity, 100)
        self.assertEqual(api.employee_history(self.people[0], user=self.workers[0])['documented_labor_hours'], 0)

    def test_work_history_intersects_membership_and_deployment_and_counts_evidenced_hours(self):
        crew = self.crew()
        start = datetime.now(timezone.utc) - timedelta(days=1)
        api.create_deployment(DeploymentRequest(crew_uid=crew.uid, work_area_uid=self.area, effective_at=start), self.project, user=self.manager)
        api.attendance(AttendanceRequest(personnel_uid=self.people[0], crew_uid=crew.uid, work_area_uid=self.area,
            work_date='2026-10-28', labor_hours=8), self.project, user=self.manager)
        history = api.employee_history(self.people[0], user=self.workers[0])
        self.assertEqual(history['documented_labor_hours'], 8)
        self.assertEqual(len(history['deployments']), 1)
        self.assertGreater(history['deployments'][0]['effective_at'], start)
        self.assertEqual(api.employee_history(self.people[1], user=self.workers[1])['deployments'], [])
        with self.assertRaises(HTTPException):
            api.attendance(AttendanceRequest(personnel_uid=self.people[0], work_area_uid=self.area,
                work_date='2026-10-28', labor_hours=20), self.project, user=self.manager)

    def test_http_privacy_permissions_project_scope_and_eligibility(self):
        task = self.task()
        app.dependency_overrides[current_user] = lambda: self.workers[0]
        self.addCleanup(app.dependency_overrides.clear)
        with TestClient(app) as client:
            response = client.get(f'/workforce/employees?project_uid={self.project}')
            self.assertEqual(response.status_code, 200)
            other = next(r for r in response.json() if r['uid'] == self.people[1])
            self.assertNotIn('email', other)
            self.assertNotIn('dossier', other)
            self.assertEqual(client.get(f'/workforce/employees/{self.people[1]}/history').status_code, 403)
            self.assertEqual(client.patch(f'/workforce/employees/{self.people[0]}', json={'can_dispatch': True}).status_code, 403)
            self.assertEqual(client.get('/workforce/task-pool?project_uid=LEGACY').status_code, 403)
            self.assertEqual(client.post(f'/workforce/tasks/{task.uid}/dispatch', json={'action': 'verify'}).status_code, 403)
        api.update_employee(self.people[0], EmployeeUpdate(skills=[]), user=self.manager)
        self.assertNotIn(task.uid, [t.uid for t in api.task_pool(self.project, user=self.workers[0])])
        with self.assertRaises(HTTPException) as error:
            api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[0])
        self.assertEqual(error.exception.status_code, 403)

    def test_proxy_identity_cannot_elevate_its_database_role(self):
        with patch.dict(os.environ, {'AUTH_MODE': 'trusted_proxy', 'AUTH_PROXY_SECRET': 'secret'}), patch(
                'backend.persistence.postgresql.session.session_factory', return_value=self.factory):
            user = current_user(x_user_uid=self.workers[0].uid, x_user_role='manager', x_auth_token='secret')
            self.assertEqual(user.role, UserRole.VIEWER)

    def test_project_transfer_preserves_uuid_and_past_experience(self):
        task = self.task()
        api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[0])
        with self.assertRaises(HTTPException):
            api.update_employee(self.people[0], EmployeeUpdate(project_uid='LEGACY'), user=self.manager)
        api.dispatch(task.uid, DispatchRequest(action='release'), user=self.workers[0])
        crew = self.crew()
        # Promote a replacement, then transfer the original leader out of the project.
        api.membership(crew.uid, self.people[1], MembershipRequest(role='lead'), user=self.manager)
        api.attendance(AttendanceRequest(personnel_uid=self.people[0], work_area_uid=self.area,
            work_date='2026-10-28', labor_hours=8), self.project, user=self.manager)
        before = api.employee_detail(self.people[0], user=self.manager)
        after = api.update_employee(self.people[0], EmployeeUpdate(project_uid='LEGACY'), user=self.manager)
        self.assertEqual(before['employee_uuid'], after['employee_uuid'])
        self.assertEqual(after['project_uid'], 'LEGACY')
        history = api.employee_history(self.people[0], user=self.workers[0])
        self.assertEqual({p['project_uid'] for p in history['project_experience']}, {self.project, 'LEGACY'})
        self.assertEqual(history['documented_labor_hours'], 8)
        self.assertTrue(all(m['ended_at'] for m in history['memberships']))
        self.assertIn(task.uid, [t['uid'] for t in history['individual_tasks']])

    def crew_job(self, mode='either', skills=None):
        task = legacy.create_task(legacy.CreateTaskRequest(project_uid=self.project, title='Claimable crew job',
            task_type='cable_termination', is_flexible=True, claim_mode=mode, work_area_uid=self.area,
            required_skills=skills or ['patching']), user=self.manager)
        api.dispatch(task.uid, DispatchRequest(action='publish'), user=self.manager)
        return task

    def test_crew_leader_claim_lifecycle_and_member_read_only(self):
        crew = self.crew()
        api.membership(crew.uid, self.people[1], MembershipRequest(role='member'), user=self.manager)
        task = self.crew_job(mode='crew')
        with self.assertRaises(HTTPException):
            api.dispatch(task.uid, DispatchRequest(action='claim', crew_uid=crew.uid), user=self.manager)
        claimed = api.dispatch(task.uid, DispatchRequest(action='claim', crew_uid=crew.uid), user=self.workers[0])
        self.assertEqual(claimed.assigned_crew_uid, crew.uid)
        self.assertIsNone(claimed.assigned_personnel_uid)
        self.assertEqual(claimed.claimed_by_personnel_uid, self.people[0])
        self.assertIn(task.uid, [t.uid for t in api.work_orders(self.project, user=self.workers[1])])
        with self.assertRaises(HTTPException) as error:
            api.dispatch(task.uid, DispatchRequest(action='start'), user=self.workers[1])
        self.assertEqual(error.exception.status_code, 403)
        api.dispatch(task.uid, DispatchRequest(action='start'), user=self.workers[0])
        api.dispatch(task.uid, DispatchRequest(action='complete'), user=self.workers[0])
        approved = api.dispatch(task.uid, DispatchRequest(action='verify'), user=self.manager)
        self.assertEqual(approved.status, 'approved')
        self.assertTrue(api.dispatch_events(task.uid, user=self.workers[1]))

    def test_crew_and_individual_racing_share_one_atomic_claim(self):
        crew = self.crew()
        task = self.crew_job()
        barrier = Barrier(2)
        def claim(index):
            barrier.wait(timeout=10)
            try:
                api.dispatch(task.uid, DispatchRequest(action='claim', crew_uid=crew.uid if index == 0 else None), user=self.workers[index])
                return 200
            except HTTPException as error:
                return error.status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(claim, [0, 1]))
        self.assertEqual(sorted(results), [200, 409])
        with self.factory() as session:
            row = session.get(db.Task, task.uid)
            self.assertNotEqual(bool(row.assigned_crew_uid), bool(row.assigned_personnel_uid))
            self.assertEqual(session.scalar(select(func.count()).select_from(db.TaskEvent).where(
                db.TaskEvent.task_uid == task.uid, db.TaskEvent.event_type == 'claimed')), 1)

    def test_crew_availability_skills_and_claim_mode_are_enforced(self):
        crew = self.crew()
        task = self.crew_job(mode='crew')
        api.crew_availability(crew.uid, CrewAvailabilityRequest(availability='unavailable', reason='Vacation'), user=self.manager)
        with self.assertRaises(HTTPException) as error:
            api.dispatch(task.uid, DispatchRequest(action='claim', crew_uid=crew.uid), user=self.workers[0])
        self.assertEqual(error.exception.status_code, 409)
        api.crew_availability(crew.uid, CrewAvailabilityRequest(availability='available'), user=self.workers[0])
        with self.assertRaises(HTTPException):
            api.dispatch(task.uid, DispatchRequest(action='claim'), user=self.workers[1])
        skilled = self.crew_job(mode='crew', skills=['patching', 'rack_dressing'])
        with self.assertRaises(HTTPException):
            api.dispatch(skilled.uid, DispatchRequest(action='claim', crew_uid=crew.uid), user=self.workers[0])
        api.update_employee(self.people[1], EmployeeUpdate(skills=['rack_dressing']), user=self.manager)
        api.membership(crew.uid, self.people[1], MembershipRequest(role='member'), user=self.manager)
        claimed = api.dispatch(skilled.uid, DispatchRequest(action='claim', crew_uid=crew.uid), user=self.workers[0])
        self.assertEqual(claimed.assigned_crew_uid, crew.uid)
        released = api.dispatch(skilled.uid, DispatchRequest(action='release'), user=self.workers[0])
        self.assertIsNone(released.assigned_crew_uid)
        self.assertIsNone(released.claimed_by_personnel_uid)

    def test_concurrent_recruitment_keeps_unassigned_worker_in_one_crew(self):
        crews = [self.crew(), self.crew()]
        barrier = Barrier(2)
        def recruit(crew):
            barrier.wait(timeout=10)
            try:
                api.recruit(crew.uid, RecruitRequest(personnel_uid=self.people[1]), user=self.manager)
                return 200
            except HTTPException as error:
                return error.status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(recruit, crews))
        self.assertEqual(sorted(results), [200, 409])
        with self.factory() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(db.CrewMember).where(
                db.CrewMember.personnel_uid == self.people[1], db.CrewMember.active.is_(True))), 1)

    def test_leader_reports_member_reads_manager_corrects_denies_and_notifies(self):
        crew = self.crew()
        api.membership(crew.uid, self.people[1], MembershipRequest(role='member'), user=self.manager)
        request = ProductionRequest(crew_uid=crew.uid, task_type='cable_pull', work_area_uid=self.area,
            work_date='2026-10-29', reported_quantity=20, labor_hours=10)
        with self.assertRaises(HTTPException) as error:
            api.create_production(request, self.project, user=self.workers[1])
        self.assertEqual(error.exception.status_code, 403)
        row = api.create_production(request, self.project, user=self.workers[0])
        self.assertEqual(len(api.production(self.project, user=self.workers[1])), 1)
        with self.assertRaises(HTTPException):
            api.review_production(row['uid'], ReviewRequest(accepted_quantity=20), user=self.workers[1])
        api.review_production(row['uid'], ReviewRequest(decision='modify', adjusted_reported_quantity=24,
            adjusted_labor_hours=8, accepted_quantity=22, note='Corrected count; two require rework.'), user=self.manager)
        corrected = api.production(self.project, user=self.workers[0])[0]
        self.assertEqual(corrected['reported_quantity'], 20)
        self.assertEqual(corrected['labor_hours'], 10)
        self.assertEqual(corrected['effective_reported_quantity'], 24)
        self.assertEqual(corrected['review_status'], 'modified')
        summary = api.production_summary(self.project, user=self.manager)[0]
        self.assertEqual(summary['reported_rate'], 3)
        self.assertEqual(summary['accepted_rate'], Decimal('2.75'))
        updates = api.notifications(self.project, user=self.workers[0])
        self.assertEqual(len(updates), 1)
        self.assertIn('Corrected count', updates[0]['message'])
        self.assertEqual(api.notifications(self.project, user=self.workers[1]), [])
        with self.assertRaises(HTTPException):
            api.mark_notification_read(updates[0]['uid'], user=self.workers[1])
        self.assertIsNotNone(api.mark_notification_read(updates[0]['uid'], user=self.workers[0])['read_at'])
        api.review_production(row['uid'], ReviewRequest(decision='deny', note='Evidence is incomplete.'), user=self.manager)
        denied = api.production(self.project, user=self.workers[1])[0]
        self.assertEqual(denied['review_status'], 'denied')
        self.assertEqual(denied['accepted_quantity'], 0)
        self.assertEqual(len(denied['qc_history']), 2)
        self.assertEqual(len(api.notifications(self.project, user=self.workers[0])), 2)


if __name__ == '__main__':
    unittest.main()
