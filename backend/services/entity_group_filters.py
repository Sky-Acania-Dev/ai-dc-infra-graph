"""Materialize cable filters into the existing entity-group member table."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone

from sqlalchemy import and_, delete, insert, or_, select
from sqlalchemy.orm import aliased

from backend.persistence.postgresql import models as db
from backend.schemas.entity_group_filters import CableGroupDefinition, CableGroupFilter, RackEndpointFilter

DEFINITION_KEY = "cable_group_definition"
logger = logging.getLogger(__name__)


def cable_filter_statement(project_uid: str, filters: CableGroupFilter):
    a_port, z_port = aliased(db.Port), aliased(db.Port)
    a_rack, z_rack = aliased(db.Cabinet), aliased(db.Cabinet)
    a_room, z_room = aliased(db.Room), aliased(db.Room)
    a_device, z_device = aliased(db.Device), aliased(db.Device)
    statement = (select(db.Cable.uid)
        .join(a_port, a_port.uid == db.Cable.a_port_uid).join(z_port, z_port.uid == db.Cable.z_port_uid)
        .join(a_rack, a_rack.uid == a_port.cabinet_uid).join(z_rack, z_rack.uid == z_port.cabinet_uid)
        .join(a_room, a_room.uid == a_rack.room_uid).join(z_room, z_room.uid == z_rack.room_uid)
        .outerjoin(a_device, a_device.uid == a_port.device_uid).outerjoin(z_device, z_device.uid == z_port.device_uid)
        .where(db.Cable.project_uid == project_uid, db.Cable.deleted_at.is_(None)))
    for model in (a_port, z_port, a_rack, z_rack, a_room, z_room):
        statement = statement.where(model.project_uid == project_uid, model.deleted_at.is_(None))

    def endpoint(scope: RackEndpointFilter, rack, room, device):
        clauses = []
        if scope.kind == "hall":
            clauses.append(or_(room.room_id == scope.hall_id, room.room_id.startswith(scope.hall_id + "-", autoescape=True)))
        elif scope.kind == "racks":
            clauses.append(rack.uid.in_(scope.rack_uids))
        if scope.device_types:
            clauses.extend([device.project_uid == project_uid, device.deleted_at.is_(None), device.device_model_name.in_(scope.device_types)])
        return and_(*clauses) if clauses else True

    forward = and_(endpoint(filters.from_endpoint, a_rack, a_room, a_device), endpoint(filters.to_endpoint, z_rack, z_room, z_device))
    if filters.direction == "either":
        reverse = and_(endpoint(filters.from_endpoint, z_rack, z_room, z_device), endpoint(filters.to_endpoint, a_rack, a_room, a_device))
        statement = statement.where(or_(forward, reverse))
    else:
        statement = statement.where(forward)
    if filters.cable_types:
        statement = statement.where(db.Cable.cable_type.in_(filters.cable_types))
    return statement


def definition_for(group: db.EntityGroup) -> CableGroupDefinition | None:
    raw = (group.metadata_json or {}).get(DEFINITION_KEY)
    if not raw or group.entity_type != "cable":
        return None
    try:
        return CableGroupDefinition.model_validate(raw)
    except ValueError:
        logger.warning("Ignoring invalid cable filter metadata for group %s", group.uid)
        return None


def save_definition(group: db.EntityGroup, definition: CableGroupDefinition):
    group.metadata_json = {**(group.metadata_json or {}), DEFINITION_KEY: definition.model_dump()}


def filtered_members(session, project_uid: str, definition: CableGroupDefinition) -> list[str]:
    matches = list(session.scalars(cable_filter_statement(project_uid, definition.filter).order_by(db.Cable.uid)))
    included = list(session.scalars(select(db.Cable.uid).where(db.Cable.project_uid == project_uid,
        db.Cable.deleted_at.is_(None), db.Cable.uid.in_(definition.included_cable_uids)))) if definition.included_cable_uids else []
    excluded = set(definition.excluded_cable_uids)
    return list(dict.fromkeys(uid for uid in [*matches, *included] if uid not in excluded))


def synchronize_group(session, group: db.EntityGroup, *, force: bool = False) -> bool:
    definition = definition_for(group)
    if not definition or not (force or definition.auto_update):
        return False
    desired = filtered_members(session, group.project_uid, definition)
    existing = dict(session.execute(select(db.EntityGroupMember.entity_uid, db.EntityGroupMember.sequence)
        .where(db.EntityGroupMember.group_uid == group.uid)).all())
    desired_set = set(desired)
    removed = sorted(set(existing) - desired_set)
    added = [uid for uid in desired if uid not in existing]
    for start in range(0, len(removed), 1000):
        session.execute(delete(db.EntityGroupMember).where(db.EntityGroupMember.group_uid == group.uid,
            db.EntityGroupMember.entity_uid.in_(removed[start:start + 1000])))
    sequence = max((number or 0 for number in existing.values()), default=0)
    for start in range(0, len(added), 1000):
        session.execute(insert(db.EntityGroupMember), [dict(group_uid=group.uid, entity_type="cable", entity_uid=uid, sequence=sequence + i + 1)
            for i, uid in enumerate(added[start:start + 1000], start=start)])
    if removed or added:
        group.updated_at = datetime.now(timezone.utc)
        session.flush()
    return bool(removed or added)


def track_manual_members(session, group: db.EntityGroup, desired: list[str]):
    if not definition_for(group):
        return
    current = set(session.scalars(select(db.EntityGroupMember.entity_uid).where(db.EntityGroupMember.group_uid == group.uid)))
    adjust_manual_members(group, set(desired) - current, current - set(desired))


def adjust_manual_members(group: db.EntityGroup, added: set[str], removed: set[str]):
    definition = definition_for(group)
    if not definition:
        return
    definition.included_cable_uids = sorted((set(definition.included_cable_uids) | added) - removed)
    definition.excluded_cable_uids = sorted((set(definition.excluded_cable_uids) | removed) - added)
    save_definition(group, definition)


def filter_options(session, project_uid: str):
    racks = session.execute(select(db.Cabinet.uid, db.Cabinet.cabinet_id, db.Room.room_id)
        .join(db.Room, db.Room.uid == db.Cabinet.room_uid).where(db.Cabinet.project_uid == project_uid,
            db.Room.project_uid == project_uid, db.Cabinet.deleted_at.is_(None), db.Room.deleted_at.is_(None))
        .order_by(db.Room.room_id, db.Cabinet.cabinet_id)).all()
    return dict(racks=[dict(uid=uid, rack_id=rack, hall_id=hall) for uid, rack, hall in racks],
        cable_types=list(session.scalars(select(db.Cable.cable_type).where(db.Cable.project_uid == project_uid,
            db.Cable.deleted_at.is_(None)).distinct().order_by(db.Cable.cable_type))),
        device_types=list(session.scalars(select(db.Device.device_model_name).where(db.Device.project_uid == project_uid,
            db.Device.deleted_at.is_(None), db.Device.device_model_name != "").distinct().order_by(db.Device.device_model_name))))


def refresh_automatic_groups():
    from backend.persistence.postgresql.session import session_factory
    with session_factory()() as session, session.begin():
        groups = session.scalars(select(db.EntityGroup).where(db.EntityGroup.entity_type == "cable", db.EntityGroup.deleted_at.is_(None))
            .order_by(db.EntityGroup.uid).with_for_update(skip_locked=True)).all()
        for group in groups:
            synchronize_group(session, group)


async def automatic_group_refresh_loop():
    while True:
        await asyncio.sleep(30)
        try:
            await asyncio.to_thread(refresh_automatic_groups)
        except Exception:
            logger.exception("Automatic cable-group refresh failed; retrying in 30 seconds")
