import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.main import app
from backend.persistence.postgresql import models as db
from backend.schemas.entity_group_filters import CableGroupFilter
from backend.services.entity_group_filters import cable_filter_statement, refresh_automatic_groups


@compiles(JSONB, "sqlite")
def sqlite_jsonb(element, compiler, **kw):
    return "JSON"


class CableGroupFilterTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        models = [db.Project, db.Building, db.Room, db.Cabinet, db.DeviceModel, db.DeviceVariant,
                  db.Device, db.Port, db.Cable, db.User, db.EntityGroup, db.EntityGroupMember, db.OperationLog]
        db.Base.metadata.create_all(self.engine, tables=[model.__table__ for model in models])
        self.factory = sessionmaker(bind=self.engine, expire_on_commit=False)
        with self.factory.begin() as session:
            for project in ("P", "Q"):
                session.add(db.Project(uid=project))
                session.add(db.Building(uid=f"{project}:A", project_uid=project, building_id="A"))
            session.flush()
            for rack, hall, model in [("R1", "DH1-1", "Leaf"), ("R2", "DH1-2", "Spine"), ("R3", "DH2", "Leaf"), ("R10", "DH10-1", "Leaf"), ("QR", "DH1-1", "Leaf")]:
                project = "Q" if rack == "QR" else "P"
                room = f"{project}:A:{hall}"
                if not session.get(db.Room, room):
                    session.add(db.Room(uid=room, project_uid=project, building_uid=f"{project}:A", room_id=hall))
                    session.flush()
                uid = f"{project}:{rack}"
                session.add(db.Cabinet(uid=uid, project_uid=project, building_uid=f"{project}:A", room_uid=room, cabinet_id=rack))
                session.add(db.Device(uid=f"{uid}:D", project_uid=project, building_uid=f"{project}:A", room_uid=room, cabinet_uid=uid, rack_unit=1, device_model_name=model))
                session.add(db.Port(uid=f"{uid}:P", project_uid=project, building_uid=f"{project}:A", room_uid=room, cabinet_uid=uid, device_uid=f"{uid}:D", port_name="P"))
            session.flush()
            for uid, a, z, kind in [("C1", "R1", "R2", "LC"), ("C2", "R2", "R1", "LC"), ("C3", "R1", "R3", "CAT6"), ("C4", "R10", "R3", "LC")]:
                self.add_cable(session, uid, a, z, kind)
            session.add(db.Cable(uid="FOREIGN", project_uid="Q", building_uid="Q:A", a_port_uid="Q:QR:P", z_port_uid="Q:QR:P", cable_type="LC"))
        self.client = TestClient(app)
        self.patch = patch("backend.api.entity_groups.session_factory", return_value=self.factory)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.client.close()
        self.engine.dispose()

    def add_cable(self, session, uid, a="R1", z="R2", kind="LC"):
        session.add(db.Cable(uid=uid, project_uid="P", building_uid="P:A", a_port_uid=f"P:{a}:P", z_port_uid=f"P:{z}:P", cable_type=kind))

    def definition(self, **extra):
        return {"version": 1, "from_endpoint": {"kind": "hall", "hall_id": "DH1"}, "cable_types": ["LC"], **extra}

    def create(self, auto=False):
        response = self.client.post("/entity-groups", json={"project_uid": "P", "name": "Filtered cables", "cable_filter": self.definition(), "auto_update": auto})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def members(self, group):
        return {member["entity_uid"] for member in group["members"]}

    def get(self, uid):
        response = self.client.get(f"/entity-groups/{uid}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_hall_shorthand_uses_boundaries_and_project_scope(self):
        with self.factory() as session:
            result = set(session.scalars(cable_filter_statement("P", CableGroupFilter.model_validate(self.definition()))))
        self.assertEqual(result, {"C1", "C2"})
        options = self.client.get("/entity-groups/cable-filter-options?project_uid=P").json()
        self.assertNotIn("Q:QR", {rack["uid"] for rack in options["racks"]})
        self.assertEqual(options["device_types"], ["Leaf", "Spine"])

    def test_direction_and_device_type_are_bound_to_the_same_endpoint(self):
        filters = self.definition(from_endpoint={"kind": "racks", "rack_uids": ["P:R1"], "device_types": ["Leaf"]},
            to_endpoint={"kind": "racks", "rack_uids": ["P:R2"], "device_types": ["Spine"]}, direction="a_to_z")
        with self.factory() as session:
            self.assertEqual(set(session.scalars(cable_filter_statement("P", CableGroupFilter.model_validate(filters)))), {"C1"})
            filters["direction"] = "either"
            self.assertEqual(set(session.scalars(cable_filter_statement("P", CableGroupFilter.model_validate(filters)))), {"C1", "C2"})
            filters["to_endpoint"]["device_types"] = ["Leaf"]
            self.assertEqual(list(session.scalars(cable_filter_statement("P", CableGroupFilter.model_validate(filters)))), [])

    def test_manual_mode_requires_apply_and_keeps_individual_adjustments(self):
        group = self.create()
        uid = group["uid"]
        self.assertEqual(self.members(group), {"C1", "C2"})
        self.assertEqual(self.client.post(f"/entity-groups/{uid}/members", json={"member_uids": ["C3"]}).status_code, 200)
        self.assertEqual(self.client.patch(f"/entity-groups/{uid}", json={"member_uids": ["C2", "C3"]}).status_code, 200)
        with self.factory.begin() as session:
            self.add_cable(session, "C5")
        self.assertEqual(self.members(self.get(uid)), {"C2", "C3"})
        preview = self.client.post("/entity-groups/preview-cable-filter", json={"project_uid": "P", "group_uid": uid, "cable_filter": self.definition()}).json()
        self.assertEqual((preview["matching_cable_count"], preview["member_count"]), (3, 3))
        applied = self.client.patch(f"/entity-groups/{uid}", json={"cable_filter": self.definition()})
        self.assertEqual(applied.status_code, 200, applied.text)
        self.assertEqual(self.members(applied.json()), {"C2", "C3", "C5"})
        saved = applied.json()["metadata_json"]["cable_group_definition"]
        self.assertEqual(saved["included_cable_uids"], ["C3"])
        self.assertEqual(saved["excluded_cable_uids"], ["C1"])

    def test_auto_toggle_refresh_worker_and_individual_edits_share_existing_members(self):
        group = self.create(True)
        uid = group["uid"]
        self.client.post(f"/entity-groups/{uid}/members", json={"member_uids": ["C3"]})
        removed = self.client.request("DELETE", f"/entity-groups/{uid}/members", json={"member_uids": ["C1"]})
        self.assertEqual(removed.status_code, 200, removed.text)
        with self.factory.begin() as session:
            self.add_cable(session, "C5")
        with patch("backend.persistence.postgresql.session.session_factory", return_value=self.factory):
            refresh_automatic_groups()
        self.assertEqual(self.members(self.get(uid)), {"C2", "C3", "C5"})
        self.client.patch(f"/entity-groups/{uid}", json={"auto_update": False})
        with self.factory.begin() as session:
            self.add_cable(session, "C6")
        self.assertEqual(self.members(self.get(uid)), {"C2", "C3", "C5"})
        resumed = self.client.patch(f"/entity-groups/{uid}", json={"auto_update": True}).json()
        self.assertEqual(self.members(resumed), {"C2", "C3", "C5", "C6"})
        self.client.post(f"/entity-groups/{uid}/members", json={"member_uids": ["C1"]})
        self.assertIn("C1", self.members(self.get(uid)))
        with self.factory.begin() as session:
            session.get(db.Cable, "C5").deleted_at = datetime.now(timezone.utc)
        self.assertNotIn("C5", self.members(self.get(uid)))

    def test_invalid_filters_and_members_do_not_change_existing_groups(self):
        group = self.create()
        uid = group["uid"]
        for body in [{"cable_filter": {"from_endpoint": {"kind": "racks"}}}, {"member_uids": ["FOREIGN"]}, {"cable_filter": self.definition(), "member_uids": ["C1"]}]:
            response = self.client.patch(f"/entity-groups/{uid}", json=body)
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.members(self.get(uid)), {"C1", "C2"})
        response = self.client.post("/entity-groups/preview-cable-filter", json={"project_uid": "Q", "group_uid": uid, "cable_filter": self.definition()})
        self.assertEqual(response.status_code, 422)

    def test_existing_manual_groups_and_zero_matches_remain_supported(self):
        created = self.client.post("/entity-groups", json={"project_uid": "P", "name": "Manual", "member_uids": ["C1"]}).json()
        self.assertEqual(self.members(created), {"C1"})
        self.assertEqual(self.client.patch(f"/entity-groups/{created['uid']}", json={"auto_update": True}).status_code, 422)
        empty = self.client.post("/entity-groups", json={"project_uid": "P", "name": "Empty", "cable_filter": self.definition(cable_types=["No such type"])}).json()
        self.assertEqual(empty["member_count"], 0)

    def test_cable_details_and_associated_racks_use_actual_group_members(self):
        group = self.create()
        self.assertEqual(set(group["associated_cabinet_uids"]), {"P:R1", "P:R2"})
        response = self.client.get(f"/entity-groups/{group['uid']}/cables")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual({cable["uid"] for cable in response.json()["cables"]}, {"C1", "C2"})
        denied = self.client.patch(f"/entity-groups/{group['uid']}", json={"auto_update": True}, headers={"x-user-role": "viewer"})
        self.assertEqual(denied.status_code, 403)


if __name__ == "__main__":
    unittest.main()
