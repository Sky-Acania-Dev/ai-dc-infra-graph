"""Exercise progress saves and dates in an isolated PostgreSQL schema."""
import os
import unittest
from datetime import datetime, timezone
from uuid import uuid4
from unittest.mock import patch

from alembic import command
from alembic.config import Config
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import sessionmaker

from backend.api.auth import AuthUser, UserRole, current_user
from backend.api.cable_progress import CableProgressSelection, UpdateSelectionProgress, cable_progress_selection, save_selection_progress, router
from backend.api.cable_progress import (
    ProgressCellScope, ProgressCellRequest, ProgressCellCablesRequest, SaveProgressCell,
    progress_cell, progress_cell_cables, save_progress_cell, cable_progress_report,
)
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.config import database_url
from backend.persistence.postgresql.mutations import MutationUser, update_cable


@unittest.skipUnless(os.environ.get("RUN_CABLE_PROGRESS_POSTGRESQL_TESTS") == "1", "set RUN_CABLE_PROGRESS_POSTGRESQL_TESTS=1")
class CableProgressPostgreSQLTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_engine(database_url())
        cls.connection = cls.engine.connect()
        cls.schema = "cable_progress_test_" + uuid4().hex
        cls.connection.execute(text(f'CREATE SCHEMA "{cls.schema}"'))
        cls.connection.execute(text(f'SET search_path TO "{cls.schema}"'))
        cls.connection.commit()
        cls.addClassCleanup(cls.clean_schema)
        config = Config("alembic.ini")
        config.attributes["connection"] = cls.connection
        command.upgrade(config, "head")
        cls.connection.commit()
        cls.factory = sessionmaker(bind=cls.connection, expire_on_commit=False)

    @classmethod
    def clean_schema(cls):
        cls.connection.rollback()
        cls.connection.execute(text("SET search_path TO public"))
        cls.connection.execute(text(f'DROP SCHEMA "{cls.schema}" CASCADE'))
        cls.connection.commit()
        cls.connection.close()
        cls.engine.dispose()

    def setUp(self):
        self.project = uuid4().hex.upper()
        self.editor = AuthUser(uid="progress-editor", display_name="Progress editor", role=UserRole.EDITOR)
        with self.factory() as session, session.begin():
            session.add(db.Project(uid=self.project))
            session.flush()
            session.add(db.Building(uid=self.project + ":A", project_uid=self.project, building_id="A"))
            session.flush()
            room = self.project + ":A:DH1-1"
            session.add(db.Room(uid=room, project_uid=self.project, building_uid=self.project + ":A", room_id="DH1-1"))
            session.flush()
            for rack, category in (("R1", "T1-RO"), ("R2", "T2-RO"), ("R3", "T0-RO")):
                uid = self.project + ":" + rack
                session.add(db.Cabinet(uid=uid, project_uid=self.project, building_uid=self.project + ":A", room_uid=room,
                                       cabinet_id=rack, category=category))
                session.flush()
                session.add(db.Port(uid=uid + ":P", project_uid=self.project, building_uid=self.project + ":A", room_uid=room,
                                    cabinet_uid=uid, port_name="P"))
            session.flush()
            for key, a, z in (("C1", "R1", "R2"), ("C2", "R2", "R1"), ("C3", "R1", "R3")):
                session.add(db.Cable(uid=self.project + ":" + key, project_uid=self.project, building_uid=self.project + ":A",
                    a_port_uid=self.project + ":" + a + ":P", z_port_uid=self.project + ":" + z + ":P", cable_type="LC", construction_phase="RoCE"))
        self.scope = CableProgressSelection(project_uid=self.project, cabinet_uids=[self.project + ":R1"])
        self.mock = patch("backend.api.cable_progress.session_factory", return_value=self.factory)
        self.mock.start()
        self.addCleanup(self.mock.stop)

    def report(self):
        return cable_progress_selection(self.scope, user=self.editor)

    def request(self, report, milestone="printed", percent=100, **extra):
        return UpdateSelectionProgress(selection=self.scope, milestone=milestone, percent=percent,
            expected_version=report.version, expected_total=sum(group.total for group in report.groups),
            scope_token=report.scope_token, request_uid=uuid4(), **extra)

    def test_dates_retries_and_reopening(self):
        request = self.request(self.report())
        saved = save_selection_progress(request, user=self.editor)
        self.assertEqual(saved.updated_cables, 3)
        self.assertEqual(save_selection_progress(request, user=self.editor), saved)
        report = self.report()
        dates = [group.milestones["printed"].completed_at for group in report.groups]
        self.assertTrue(all(dates))
        self.assertTrue(all(group.milestones["printed"].dated_complete == group.total for group in report.groups))
        self.assertEqual(save_selection_progress(self.request(report), user=self.editor).updated_cables, 0)
        self.assertEqual([group.milestones["printed"].completed_at for group in self.report().groups], dates)
        save_selection_progress(self.request(self.report(), percent=0), user=self.editor)
        self.assertTrue(all(group.milestones["printed"].completed_at is None for group in self.report().groups))
        save_selection_progress(self.request(self.report()), user=self.editor)
        self.assertTrue(all(group.milestones["printed"].completed_at >= min(dates) for group in self.report().groups))

    def test_group_scope_and_partial_dressing(self):
        request = self.request(self.report(), milestone="dressed", percent=37)
        request.network, request.connection, request.expected_total = "back_end", "t2-t1", 2
        saved = save_selection_progress(request, user=self.editor)
        self.assertEqual(saved.updated_cables, 2)
        totals = {group.connection: group for group in self.report().groups}
        self.assertAlmostEqual(totals["t2-t1"].milestones["dressed"].credit, .74)
        self.assertEqual(totals["t1-t0"].milestones["dressed"].credit, 0)
        self.assertIsNone(totals["t2-t1"].milestones["dressed"].completed_at)

    def test_conflict_is_atomic_and_regular_editor_updates_dates(self):
        old = self.report()
        with self.factory() as session, session.begin():
            update_cable(session, cable_uid=self.project + ":C1", current_phase={"name": "dress_termination",
                "task_values": {"routing_dress": {"task_type": "percent", "value": 60}}},
                user=MutationUser(uid=self.editor.uid, role="editor"))
        with self.assertRaises(HTTPException) as conflict:
            save_selection_progress(self.request(old), user=self.editor)
        self.assertEqual(conflict.exception.status_code, 409)
        with self.factory() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(db.CableMilestone).where(
                db.CableMilestone.cable_uid.like(self.project + ":%"), db.CableMilestone.milestone == "printed")), 0)
        dressed = [group.milestones["dressed"] for group in self.report().groups]
        self.assertAlmostEqual(sum(step.credit for step in dressed), .6)
        self.assertTrue(any(step.updated_at for step in dressed))

    def test_endpoint_side_can_change_at_same_percentage(self):
        save_selection_progress(self.request(self.report(), milestone="patched", percent=50, side="a"), user=self.editor)
        save_selection_progress(self.request(self.report(), milestone="patched", percent=50, side="z"), user=self.editor)
        with self.factory() as session:
            cable = session.get(db.Cable, self.project + ":C1")
            self.assertEqual(cable.current_phase["task_values"]["a_side"]["value"], "not_terminated")
            self.assertEqual(cable.current_phase["task_values"]["z_side"]["value"], "terminated")

    def test_viewer_is_read_only_and_inventory_change_conflicts(self):
        request = self.request(self.report())
        viewer = AuthUser(uid="viewer", display_name="Viewer", role=UserRole.VIEWER)
        with self.assertRaises(HTTPException) as forbidden:
            save_selection_progress(request, user=viewer)
        self.assertEqual(forbidden.exception.status_code, 403)
        request.scope_token = "0" * 32
        with self.assertRaises(HTTPException) as conflict:
            save_selection_progress(request, user=self.editor)
        self.assertEqual(conflict.exception.status_code, 409)

    def test_legacy_completed_date_stays_unknown_and_other_steps_are_preserved(self):
        with self.factory() as session, session.begin():
            cable = session.get(db.Cable, self.project + ":C1")
            cable.progress = {"a_side_terminated": "complete", "labeled": "complete"}
        report = self.report()
        labeled = [group.milestones["labeled"] for group in report.groups if group.milestones["labeled"].complete]
        self.assertTrue(labeled)
        self.assertEqual(labeled[0].dated_complete, 0)
        self.assertIsNone(labeled[0].completed_at)
        save_selection_progress(self.request(report, milestone="dressed", percent=25), user=self.editor)
        with self.factory() as session:
            cable = session.get(db.Cable, self.project + ":C1")
            self.assertEqual(cable.current_phase["task_values"]["a_side"]["value"], "terminated")
            self.assertEqual(cable.current_phase["task_values"]["z_side"]["value"], "not_terminated")
        self.assertAlmostEqual(sum(group.milestones["patched"].credit for group in self.report().groups), .5)

    def test_http_save_serialization_and_permissions(self):
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[current_user] = lambda: self.editor
        with TestClient(app) as client:
            initial = client.post("/topology/cable-progress/selection", json=self.scope.model_dump()).json()
            request = self.request(self.report(), milestone="dressed", percent=100)
            response = client.patch("/topology/cable-progress/selection", json=request.model_dump(mode="json"))
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["updated_cables"], 3)
            updated = client.post("/topology/cable-progress/selection", json=self.scope.model_dump()).json()
            self.assertGreater(updated["version"], initial["version"])
            self.assertTrue(all(group["milestones"]["dressed"]["completed_at"] for group in updated["groups"]))
            app.dependency_overrides[current_user] = lambda: AuthUser(uid="viewer", display_name="Viewer", role=UserRole.VIEWER)
            forbidden = client.patch("/topology/cable-progress/selection", json=request.model_dump(mode="json"))
            self.assertEqual(forbidden.status_code, 403)

    def test_preparation_advances_without_reverting_later_steps(self):
        save_selection_progress(self.request(self.report(), milestone="labeled"), user=self.editor)
        with self.factory() as session:
            self.assertEqual(session.get(db.Cable, self.project + ":C1").current_phase["task_values"]["preparation"]["value"], "labeled")
        save_selection_progress(self.request(self.report(), milestone="routed"), user=self.editor)
        save_selection_progress(self.request(self.report(), milestone="labeled", percent=0), user=self.editor)
        with self.factory() as session:
            self.assertEqual(session.get(db.Cable, self.project + ":C1").current_phase["task_values"]["preparation"]["value"], "pulled")

    def test_validation_preserves_existing_termination_completion_date(self):
        save_selection_progress(self.request(self.report(), milestone="patched"), user=self.editor)
        with self.factory() as session:
            original = session.get(db.CableMilestone, (self.project + ":C1", "patched")).completed_at
        with self.factory() as session, session.begin():
            update_cable(session, cable_uid=self.project + ":C1", current_phase={"name": "validation"},
                         user=MutationUser(uid=self.editor.uid, role="editor"))
        with self.factory() as session:
            self.assertEqual(session.get(db.CableMilestone, (self.project + ":C1", "patched")).completed_at, original)

    def cell(self, milestone="printed", **filters):
        return ProgressCellRequest(scope=ProgressCellScope(project_uid=self.project, network="back_end",
            connection=filters.pop("connection", "t2-t1"), **filters), milestone=milestone)

    def cell_save(self, cell, *, action="estimate", percent=95, exceptions=(), snapshot=None):
        report = snapshot or progress_cell(cell, user=self.editor)
        return SaveProgressCell(**cell.model_dump(), action=action, percent=percent, exception_uids=list(exceptions),
            expected_version=report.version, expected_total=report.total, scope_token=report.scope_token, request_uid=uuid4())

    def test_cell_estimate_persists_without_changing_cables_and_can_be_discarded(self):
        cell = self.cell(location="inside", hall="DH1-1", cable_family="lc")
        saved = save_progress_cell(self.cell_save(cell, percent=97.25), user=self.editor)
        self.assertEqual(saved.updated_cables, 0)
        self.assertEqual(saved.cell_update.estimate.percent, 97.25)
        self.assertEqual(saved.cell_update.progress.complete, 0)
        report = progress_cell(cell, user=self.editor)
        self.assertEqual(report.estimate.percent, 97.25)
        self.assertEqual(report.milestones["printed"].credit, 0)
        estimates = cable_progress_report(project_uid=self.project, user=self.editor).estimates
        self.assertEqual(len(estimates), 1)
        self.assertEqual(estimates[0].scope, cell.scope)
        self.assertIsNone(progress_cell(self.cell(), user=self.editor).estimate)
        with self.factory() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(db.CableMilestone).where(
                db.CableMilestone.cable_uid.like(self.project + ":%"))), 0)
        save_progress_cell(self.cell_save(cell, action="discard"), user=self.editor)
        self.assertIsNone(progress_cell(cell, user=self.editor).estimate)

    def test_cell_complete_resolves_exact_scope_with_dates_and_safe_retry(self):
        cell = self.cell()
        save_progress_cell(self.cell_save(cell), user=self.editor)
        request = self.cell_save(cell, action="complete")
        saved = save_progress_cell(request, user=self.editor)
        self.assertEqual(saved.updated_cables, 2)
        self.assertEqual(saved.cell_update.progress.complete, 2)
        self.assertEqual(saved.cell_update.progress.dated_complete, 2)
        self.assertIsNone(saved.cell_update.estimate)
        self.assertEqual(save_progress_cell(request, user=self.editor), saved)
        report = progress_cell(cell, user=self.editor)
        self.assertEqual(saved.cell_update.progress, report.milestones["printed"])
        self.assertIsNone(report.estimate)
        self.assertEqual(report.milestones["printed"].complete, 2)
        self.assertEqual(report.milestones["printed"].dated_complete, 2)
        self.assertIsNotNone(report.milestones["printed"].completed_at)
        self.assertEqual(progress_cell(self.cell(connection="t1-t0"), user=self.editor).milestones["printed"].complete, 0)
        self.assertEqual(report.milestones["labeled"].complete, 0)

    def test_cell_hundred_stays_tentative_across_reads_and_retries(self):
        cell = self.cell()
        request = self.cell_save(cell, percent=100)
        saved = save_progress_cell(request, user=self.editor)
        self.assertEqual(saved.updated_cables, 0)
        self.assertEqual(save_progress_cell(request, user=self.editor), saved)
        for _ in range(2):
            report = progress_cell(cell, user=self.editor)
            self.assertEqual(report.estimate.percent, 100)
            self.assertEqual(report.milestones["printed"].complete, 0)
            self.assertIsNone(report.milestones["printed"].completed_at)
        self.assertEqual(cable_progress_report(project_uid=self.project, user=self.editor).estimates[0].percent, 100)
        with self.factory() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(db.CableMilestone).where(
                db.CableMilestone.cable_uid.like(self.project + ":%"))), 0)
        save_progress_cell(self.cell_save(cell, action="complete"), user=self.editor)
        resolved = progress_cell(cell, user=self.editor)
        self.assertIsNone(resolved.estimate)
        self.assertEqual(resolved.milestones["printed"].complete, 2)
        self.assertEqual(resolved.milestones["printed"].dated_complete, 2)

    def test_cell_exceptions_reopen_completed_and_preserve_partial_progress(self):
        manager = self.editor.model_copy(update={"role": UserRole.MANAGER})
        cell = self.cell("dressed")
        save_progress_cell(self.cell_save(cell, action="complete"), user=self.editor)
        original_date = progress_cell(cell, user=self.editor).milestones["dressed"].completed_at
        request = self.cell_save(cell, action="resolve", exceptions=[self.project + ":C1"])
        save_progress_cell(request, user=manager)
        report = progress_cell(cell, user=self.editor)
        self.assertEqual(report.milestones["dressed"].credit, 1)
        self.assertEqual(report.milestones["dressed"].complete, 1)
        self.assertEqual(report.milestones["dressed"].completed_at, original_date)
        with self.factory() as session, session.begin():
            update_cable(session, cable_uid=self.project + ":C1", current_phase={"name": "dress_termination",
                "task_values": {"routing_dress": {"task_type": "percent", "value": 40}}},
                user=MutationUser(uid=self.editor.uid, role="editor"))
        save_progress_cell(self.cell_save(cell, action="resolve", exceptions=[self.project + ":C1"]), user=manager)
        self.assertAlmostEqual(progress_cell(cell, user=self.editor).milestones["dressed"].credit, 1.4)

    def test_cell_conflicts_and_exception_validation_are_atomic(self):
        cell = self.cell()
        initial = progress_cell(cell, user=self.editor)
        save_progress_cell(self.cell_save(cell), user=self.editor)
        with self.assertRaises(HTTPException) as conflict:
            save_progress_cell(self.cell_save(cell, percent=100, snapshot=initial), user=self.editor)
        self.assertEqual(conflict.exception.status_code, 409)
        manager = self.editor.model_copy(update={"role": UserRole.MANAGER})
        with self.assertRaises(HTTPException) as invalid:
            save_progress_cell(self.cell_save(cell, action="resolve", exceptions=[self.project + ":C3"]), user=manager)
        self.assertEqual(invalid.exception.status_code, 422)
        stale = self.cell_save(cell, percent=100)
        with self.factory() as session, session.begin():
            update_cable(session, cable_uid=self.project + ":C1", progress={"printed": "complete"},
                         user=MutationUser(uid=self.editor.uid, role="editor"))
        with self.assertRaises(HTTPException) as conflict:
            save_progress_cell(stale, user=self.editor)
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual(progress_cell(cell, user=self.editor).milestones["printed"].complete, 1)
        stale.scope_token = "0" * 32
        with self.assertRaises(HTTPException) as inventory:
            save_progress_cell(stale, user=self.editor)
        self.assertEqual(inventory.exception.status_code, 409)
        self.assertIsNotNone(progress_cell(cell, user=self.editor).estimate)

    def test_cell_cable_search_pagination_permissions_and_empty_scope(self):
        cell = self.cell()
        listing = progress_cell_cables(ProgressCellCablesRequest(**cell.model_dump(), limit=1, offset=1), user=self.editor)
        self.assertEqual(listing["total"], 2)
        self.assertEqual(listing["rows"][0]["uid"], self.project + ":C2")
        self.assertEqual(progress_cell_cables(ProgressCellCablesRequest(**cell.model_dump(), search="%"), user=self.editor)["total"], 0)
        self.assertEqual(progress_cell_cables(ProgressCellCablesRequest(**cell.model_dump(), search=":C1"), user=self.editor)["total"], 1)
        self.assertEqual(progress_cell(self.cell(cable_family="ib"), user=self.editor).total, 0)
        with self.assertRaises(HTTPException) as forbidden:
            save_progress_cell(self.cell_save(cell, action="resolve"), user=self.editor)
        self.assertEqual(forbidden.exception.status_code, 403)
        with self.assertRaises(HTTPException) as forbidden:
            save_progress_cell(self.cell_save(cell), user=self.editor.model_copy(update={"role": UserRole.VIEWER}))
        self.assertEqual(forbidden.exception.status_code, 403)
        with self.assertRaises(HTTPException) as forbidden:
            save_progress_cell(self.cell_save(cell, action="complete"), user=self.editor.model_copy(update={"role": UserRole.VIEWER}))
        self.assertEqual(forbidden.exception.status_code, 403)

    def test_cell_http_serialization_and_filtered_rack_pair(self):
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[current_user] = lambda: self.editor
        cell = self.cell(switch_uid=self.project + ":R1", peer_uid=self.project + ":R2", cable_type="LC", construction_phase="RoCE")
        with TestClient(app) as client:
            report = client.post("/topology/cable-progress/cell", json=cell.model_dump())
            self.assertEqual(report.status_code, 200, report.text)
            self.assertEqual(report.json()["total"], 2)
            request = self.cell_save(cell, percent=100)
            response = client.patch("/topology/cable-progress/cell", json=request.model_dump(mode="json"))
            self.assertEqual(response.status_code, 200, response.text)
            estimates = client.get("/topology/cable-progress", params={"project_uid": self.project}).json()["estimates"]
            self.assertEqual(estimates[0]["percent"], 100)
            self.assertEqual(response.json()["updated_cables"], 0)
            reread = client.post("/topology/cable-progress/cell", json=cell.model_dump()).json()
            self.assertEqual(reread["estimate"]["percent"], 100)
            self.assertEqual(reread["milestones"]["printed"]["complete"], 0)
            self.assertEqual(client.post("/topology/cable-progress/cell/cables", json=cell.model_dump()).json()["total"], 2)

    def test_cell_hall_and_fdp_face_membership_is_exact(self):
        with self.factory() as session, session.begin():
            room_uid = self.project + ":A:DH1-2"
            session.add(db.Room(uid=room_uid, project_uid=self.project, building_uid=self.project + ":A", room_id="DH1-2"))
            session.flush()
            rack = session.get(db.Cabinet, self.project + ":R2")
            rack.room_uid, rack.category = room_uid, "FDP"
            port = session.get(db.Port, self.project + ":R2:P")
            port.position = {"fdp_face": "W"}
            session.add(db.Port(uid=self.project + ":R2:B", project_uid=self.project, building_uid=self.project + ":A",
                room_uid=room_uid, cabinet_uid=self.project + ":R2", port_name="B", position={"fdp_face": "B"}))
            session.flush()
            session.get(db.Cable, self.project + ":C2").a_port_uid = self.project + ":R2:B"
        cross = self.cell(connection="t1-fdp", location="cross")
        self.assertEqual(progress_cell(cross, user=self.editor).total, 2)
        self.assertEqual(progress_cell(self.cell(connection="t1-fdp", location="inside", hall="DH1-1"), user=self.editor).total, 0)
        face = self.cell(connection="t1-fdp", location="cross", switch_uid=self.project + ":R1", peer_uid=self.project + ":R2",
            cable_type="LC", construction_phase="RoCE", fdp_face="B")
        self.assertEqual(progress_cell(face, user=self.editor).total, 1)
        save_progress_cell(self.cell_save(face, action="complete"), user=self.editor)
        self.assertEqual(progress_cell(cross, user=self.editor).milestones["printed"].complete, 1)
        with self.factory() as session:
            self.assertIsNone(session.get(db.CableMilestone, (self.project + ":C1", "printed")))
            self.assertEqual(session.get(db.CableMilestone, (self.project + ":C2", "printed")).percent, 100)

    def test_confirmed_cell_preserves_unknown_historical_dates_and_partial_progress(self):
        cell = self.cell("dressed")
        with self.factory() as session, session.begin():
            session.get(db.Cable, self.project + ":C1").progress = {"dressed": "complete"}
        saved = save_progress_cell(self.cell_save(cell, action="complete"), user=self.editor)
        self.assertEqual(saved.cell_update.progress.dated_complete, 1)
        self.assertEqual(saved.cell_update.progress, progress_cell(cell, user=self.editor).milestones["dressed"])
        with self.factory() as session, session.begin():
            update_cable(session, cable_uid=self.project + ":C1", current_phase={"name": "dress_termination",
                "task_values": {"routing_dress": {"task_type": "percent", "value": 40}}},
                user=MutationUser(uid=self.editor.uid, role="editor"))
        manager = self.editor.model_copy(update={"role": UserRole.MANAGER})
        saved = save_progress_cell(self.cell_save(cell, action="resolve", exceptions=[self.project + ":C1"]), user=manager)
        self.assertEqual(saved.cell_update.progress.credit, 1.4)
        self.assertEqual(saved.cell_update.progress, progress_cell(cell, user=self.editor).milestones["dressed"])

    def test_empty_project_report_keeps_its_version_for_cache_revalidation(self):
        saved = save_progress_cell(self.cell_save(self.cell()), user=self.editor)
        with self.factory() as session, session.begin():
            for cable in session.scalars(select(db.Cable).where(db.Cable.project_uid == self.project)):
                cable.deleted_at = datetime.now(timezone.utc)
        empty = cable_progress_report(project_uid=self.project, user=self.editor)
        self.assertEqual(empty.groups, [])
        self.assertEqual(empty.version, saved.version)
