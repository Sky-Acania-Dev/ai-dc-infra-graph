from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, insert, select
from sqlalchemy.exc import IntegrityError, ProgrammingError

from backend.api.auth import AuthUser, current_user, require_manager
from backend.api.topology import (
    CabinetCableDetailResponse,
    _postgres_cable_detail,
    _postgres_cable_detail_columns,
    _postgres_source_update_statuses,
)
from backend.core.config import DEFAULT_PROJECT_UID, use_postgresql_topology_storage
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.filter_presets import FILTER_FIELD_DEFINITIONS, FilterPayload, validate_filter_payload
from backend.persistence.postgresql.entity_filters import entity_model, resolve_entity_filter
from backend.persistence.postgresql.session import session_factory
from backend.schemas.entity_group_filters import CableGroupDefinition, CableGroupFilter
from backend.services.entity_group_filters import (
    adjust_manual_members, cable_filter_statement, definition_for, filter_options, filtered_members,
    save_definition, synchronize_group, track_manual_members,
)


router = APIRouter(prefix="/entity-groups", tags=["entity-groups"])
SUPPORTED_ENTITY_TYPES = {"cable", "cabinet", "device", "port", "bundle"}


class EntityGroupMemberRecord(BaseModel):
    entity_type: str
    entity_uid: str
    sequence: int | None = None
    created_at: datetime | None = None


class EntityGroupRecord(BaseModel):
    uid: str
    project_uid: str
    name: str
    description: str = ""
    entity_type: str
    owner_user_uid: str | None = None
    metadata_json: dict[str, Any] = Field(default_factory=dict)
    members: list[EntityGroupMemberRecord] = Field(default_factory=list)
    member_count: int = 0
    associated_cabinet_uids: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class CableGroupSourceRecord(BaseModel):
    group: str
    cable_count: int


class EntityGroupCreateRequest(BaseModel):
    uid: str | None = None
    project_uid: str = DEFAULT_PROJECT_UID
    name: str
    description: str = ""
    entity_type: str = "cable"
    metadata_json: dict[str, Any] = Field(default_factory=dict)
    member_uids: list[str] = Field(default_factory=list)
    cable_filter: CableGroupFilter | None = None
    auto_update: bool = False


class EntityGroupUpdateRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    metadata_json: dict[str, Any] | None = None
    member_uids: list[str] | None = None
    cable_filter: CableGroupFilter | None = None
    auto_update: bool | None = None


class CableFilterPreviewRequest(BaseModel):
    project_uid: str = DEFAULT_PROJECT_UID
    cable_filter: CableGroupFilter
    group_uid: str | None = None


class EntityGroupMembersRequest(BaseModel):
    member_uids: list[str] = Field(min_length=1)


class EntityGroupFromFilterRequest(BaseModel):
    uid: str | None = None
    project_uid: str = DEFAULT_PROJECT_UID
    name: str
    description: str = ""
    entity_type: str = "cable"
    filter_payload: dict[str, Any]
    metadata_json: dict[str, Any] = Field(default_factory=dict)
    limit: int = Field(default=100_000, ge=1, le=500_000)


@router.get("", response_model=list[EntityGroupRecord])
def list_entity_groups(
    project_uid: str = DEFAULT_PROJECT_UID,
    entity_type: str | None = None,
    user: AuthUser = Depends(current_user),
) -> list[EntityGroupRecord]:
    _require_postgresql()
    normalized_entity_type = _optional_entity_type(entity_type)
    with session_factory()() as session, session.begin():
        clauses = [db.EntityGroup.project_uid == project_uid, db.EntityGroup.deleted_at.is_(None)]
        if normalized_entity_type:
            clauses.append(db.EntityGroup.entity_type == normalized_entity_type)
        try:
            rows = session.execute(
                select(db.EntityGroup).where(*clauses).order_by(db.EntityGroup.entity_type, db.EntityGroup.name).with_for_update()
            ).scalars().all()
        except ProgrammingError as exc:
            if "entity_groups" not in str(exc):
                raise
            return []
        for row in rows:
            synchronize_group(session, row)
        return [_record(session, row, catalog=True) for row in rows]


@router.get("/cable-filter-options")
def get_cable_filter_options(project_uid: str = DEFAULT_PROJECT_UID, user: AuthUser = Depends(current_user)):
    _require_postgresql()
    with session_factory()() as session:
        return filter_options(session, project_uid)


@router.post("/preview-cable-filter")
def preview_cable_filter(request: CableFilterPreviewRequest, user: AuthUser = Depends(current_user)):
    _require_postgresql()
    with session_factory()() as session:
        definition = CableGroupDefinition(filter=request.cable_filter)
        if request.group_uid:
            group = _group_or_404(session, request.group_uid)
            if group.project_uid != request.project_uid or group.entity_type != "cable":
                raise HTTPException(422, "The group must be a cable group in the selected project.")
            definition = definition_for(group) or definition
            definition.filter = request.cable_filter
        count = session.scalar(select(func.count()).select_from(cable_filter_statement(request.project_uid, request.cable_filter).subquery()))
        return {"matching_cable_count": count, "member_count": len(filtered_members(session, request.project_uid, definition))
            if definition.included_cable_uids or definition.excluded_cable_uids else count,
            "included_count": len(definition.included_cable_uids), "excluded_count": len(definition.excluded_cable_uids)}


@router.get("/source-cable-groups", response_model=list[CableGroupSourceRecord])
def list_source_cable_groups(
    project_uid: str = DEFAULT_PROJECT_UID,
    user: AuthUser = Depends(current_user),
) -> list[CableGroupSourceRecord]:
    _require_postgresql()
    with session_factory()() as session:
        rows = session.execute(
            select(db.Cable.cable_group, func.count(db.Cable.uid))
            .where(
                db.Cable.project_uid == project_uid,
                db.Cable.deleted_at.is_(None),
                db.Cable.cable_group != "",
            )
            .group_by(db.Cable.cable_group)
            .order_by(db.Cable.cable_group)
        ).all()
        return [CableGroupSourceRecord(group=row.cable_group, cable_count=row[1]) for row in rows]


@router.post("", response_model=EntityGroupRecord)
def create_entity_group(request: EntityGroupCreateRequest, user: AuthUser = Depends(current_user)) -> EntityGroupRecord:
    _require_postgresql()
    require_manager(user)
    entity_type = _entity_type(request.entity_type)
    if request.cable_filter is not None and (entity_type != "cable" or request.member_uids):
        raise HTTPException(422, "Cable filters require a cable group without an explicit member list.")
    if request.auto_update and request.cable_filter is None:
        raise HTTPException(422, "Auto-update requires cable filters.")
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Group name is required.")
    with session_factory()() as session:
        with session.begin():
            _ensure_user(session, user)
            group = _prepare_group_for_create(
                session,
                uid=request.uid,
                project_uid=request.project_uid,
                entity_type=entity_type,
                name=name,
                description=request.description.strip(),
                owner_user_uid=user.uid,
                metadata_json=request.metadata_json,
            )
            if request.cable_filter is not None:
                save_definition(group, CableGroupDefinition(filter=request.cable_filter, auto_update=request.auto_update))
                synchronize_group(session, group, force=True)
            else:
                _replace_members(session, group, request.member_uids)
        return _record(session, group)


@router.post("/from-filter", response_model=EntityGroupRecord)
def create_entity_group_from_filter(
    request: EntityGroupFromFilterRequest,
    user: AuthUser = Depends(current_user),
) -> EntityGroupRecord:
    _require_postgresql()
    require_manager(user)
    entity_type = _entity_type(request.entity_type)
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Group name is required.")
    try:
        filter_payload = validate_filter_payload(entity_type, request.filter_payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    with session_factory()() as session:
        with session.begin():
            _ensure_user(session, user)
            member_uids = resolve_entity_filter(session, project_uid=request.project_uid, entity_type=entity_type, filter_payload=filter_payload, limit=request.limit)
            if not member_uids:
                raise HTTPException(status_code=404, detail="No entities matched the filter payload.")

            metadata = {
                **request.metadata_json,
                "source": "filter_import",
                "filter_payload": filter_payload.model_dump(),
            }
            group = _prepare_group_for_create(
                session,
                uid=request.uid,
                project_uid=request.project_uid,
                entity_type=entity_type,
                name=name,
                description=request.description.strip(),
                owner_user_uid=user.uid,
                metadata_json=metadata,
            )
            _replace_members(session, group, member_uids)
            group.updated_at = datetime.now(timezone.utc)
        return _record(session, group)


@router.get("/{group_uid}", response_model=EntityGroupRecord)
def get_entity_group(group_uid: str, user: AuthUser = Depends(current_user)) -> EntityGroupRecord:
    _require_postgresql()
    with session_factory()() as session, session.begin():
        group = _group_or_404(session, group_uid)
        synchronize_group(session, group)
        return _record(session, group)


@router.get("/{group_uid}/cables", response_model=CabinetCableDetailResponse)
def get_entity_group_cables(
    group_uid: str,
    user: AuthUser = Depends(current_user),
    limit: int | None = Query(default=None, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> CabinetCableDetailResponse:
    _require_postgresql()
    with session_factory()() as session, session.begin():
        group = _group_or_404(session, group_uid)
        if group.entity_type != "cable":
            raise HTTPException(status_code=422, detail="Cable detail is only available for cable groups.")
        synchronize_group(session, group)
        if limit is not None:
            member_join = (db.EntityGroupMember.entity_uid == db.Cable.uid)
            conditions = (db.EntityGroupMember.group_uid == group.uid, db.EntityGroupMember.entity_type == "cable",
                          db.Cable.project_uid == group.project_uid, db.Cable.deleted_at.is_(None))
            total = session.scalar(select(func.count()).select_from(db.Cable)
                                   .join(db.EntityGroupMember, member_join).where(*conditions)) or 0
            rows = session.execute(select(*_postgres_cable_detail_columns()).join(db.EntityGroupMember, member_join)
                                   .where(*conditions).order_by(db.EntityGroupMember.sequence, db.Cable.uid)
                                   .offset(offset).limit(limit)).all()
            statuses = _postgres_source_update_statuses(session, [row.uid for row in rows], project_uid=group.project_uid)
            return CabinetCableDetailResponse(
                source_cabinet_uid=group.uid, target_cabinet_uid=group.name,
                cables=[_postgres_cable_detail(row, change_status=statuses.get(row.uid, "green")) for row in rows],
                total_cables=total, limit=limit, offset=offset, has_more=offset + len(rows) < total,
            )
        cable_uids = [member.entity_uid for member in _members(session, group.uid)]
        if not cable_uids:
            return CabinetCableDetailResponse(
                source_cabinet_uid=group.uid,
                target_cabinet_uid=group.name,
                cables=[],
                total_cables=0,
                limit=0,
                offset=0,
                has_more=False,
            )

        rows = session.execute(
            select(*_postgres_cable_detail_columns()).where(
                db.Cable.uid.in_(select(db.EntityGroupMember.entity_uid).where(db.EntityGroupMember.group_uid == group.uid,
                    db.EntityGroupMember.entity_type == "cable")),
                db.Cable.deleted_at.is_(None),
            )
        ).all()
        row_by_uid = {row.uid: row for row in rows}
        change_statuses = _postgres_source_update_statuses(session, cable_uids, project_uid=group.project_uid)
        cables = [
            _postgres_cable_detail(row_by_uid[cable_uid], change_status=change_statuses.get(cable_uid, "green"))
            for cable_uid in cable_uids
            if cable_uid in row_by_uid
        ]
        return CabinetCableDetailResponse(
            source_cabinet_uid=group.uid,
            target_cabinet_uid=group.name,
            cables=cables,
            total_cables=len(cables),
            limit=len(cables),
            offset=0,
            has_more=False,
        )


@router.patch("/{group_uid}", response_model=EntityGroupRecord)
def update_entity_group(
    group_uid: str,
    request: EntityGroupUpdateRequest,
    user: AuthUser = Depends(current_user),
) -> EntityGroupRecord:
    _require_postgresql()
    require_manager(user)
    with session_factory()() as session:
        with session.begin():
            _ensure_user(session, user)
            group = _group_or_404(session, group_uid)
            if any(value is not None for value in (request.metadata_json, request.member_uids, request.cable_filter, request.auto_update)):
                _require_manual_membership(group)
            if request.name is not None:
                name = request.name.strip()
                if not name:
                    raise HTTPException(status_code=422, detail="Group name is required.")
                group.name = name
            if request.description is not None:
                group.description = request.description.strip()
            if request.metadata_json is not None:
                group.metadata_json = request.metadata_json
            if request.cable_filter is not None or request.auto_update is not None:
                if group.entity_type != "cable" or request.member_uids is not None:
                    raise HTTPException(422, "Apply cable filters separately from individual member edits.")
                definition = definition_for(group)
                if definition is None:
                    if request.cable_filter is None:
                        raise HTTPException(422, "Apply cable filters before enabling auto-update.")
                    definition = CableGroupDefinition(filter=request.cable_filter)
                if request.cable_filter is not None:
                    definition.filter = request.cable_filter
                if request.auto_update is not None:
                    definition.auto_update = request.auto_update
                save_definition(group, definition)
                synchronize_group(session, group, force=request.cable_filter is not None)
            if request.member_uids is not None:
                _replace_members(session, group, request.member_uids)
            group.updated_at = datetime.now(timezone.utc)
            try:
                session.flush()
            except IntegrityError as exc:
                raise HTTPException(status_code=409, detail="A group with this name already exists.") from exc
        return _record(session, group)


@router.post("/{group_uid}/members", response_model=EntityGroupRecord)
def add_entity_group_members(
    group_uid: str,
    request: EntityGroupMembersRequest,
    user: AuthUser = Depends(current_user),
) -> EntityGroupRecord:
    _require_postgresql()
    require_manager(user)
    with session_factory()() as session:
        with session.begin():
            group = _group_or_404(session, group_uid)
            _require_manual_membership(group)
            requested = _normalized_member_uids(group.entity_type, request.member_uids)
            _validate_members_exist(session, group.project_uid, group.entity_type, requested)
            existing = set(session.scalars(select(db.EntityGroupMember.entity_uid).where(db.EntityGroupMember.group_uid == group.uid,
                db.EntityGroupMember.entity_uid.in_(requested))))
            added = [uid for uid in requested if uid not in existing]
            sequence = session.scalar(select(func.max(db.EntityGroupMember.sequence)).where(db.EntityGroupMember.group_uid == group.uid)) or 0
            if added:
                for start in range(0, len(added), 1000):
                    session.execute(insert(db.EntityGroupMember), [dict(group_uid=group.uid, entity_type=group.entity_type,
                        entity_uid=uid, sequence=sequence + i + 1) for i, uid in enumerate(added[start:start + 1000], start=start)])
                adjust_manual_members(group, set(added), set())
            group.updated_at = datetime.now(timezone.utc)
        return _record(session, group)


@router.delete("/{group_uid}/members", response_model=EntityGroupRecord)
def remove_entity_group_members(group_uid: str, request: EntityGroupMembersRequest = Body(...), user: AuthUser = Depends(current_user)):
    _require_postgresql()
    require_manager(user)
    with session_factory()() as session, session.begin():
        group = _group_or_404(session, group_uid)
        _require_manual_membership(group)
        requested = _normalized_member_uids(group.entity_type, request.member_uids)
        removed = set(session.scalars(select(db.EntityGroupMember.entity_uid).where(db.EntityGroupMember.group_uid == group.uid,
            db.EntityGroupMember.entity_uid.in_(requested))))
        session.execute(delete(db.EntityGroupMember).where(db.EntityGroupMember.group_uid == group.uid,
            db.EntityGroupMember.entity_uid.in_(requested)))
        adjust_manual_members(group, set(), removed)
        group.updated_at = datetime.now(timezone.utc)
        session.flush()
        return _record(session, group)


@router.delete("/{group_uid}", response_model=dict[str, bool])
def delete_entity_group(group_uid: str, user: AuthUser = Depends(current_user)) -> dict[str, bool]:
    _require_postgresql()
    require_manager(user)
    with session_factory()() as session:
        with session.begin():
            group = _group_or_404(session, group_uid)
            group.deleted_at = datetime.now(timezone.utc)
            group.updated_at = group.deleted_at
        return {"ok": True}


def _prepare_group_for_create(
    session,
    *,
    uid: str | None,
    project_uid: str,
    entity_type: str,
    name: str,
    description: str,
    owner_user_uid: str | None,
    metadata_json: dict[str, Any],
) -> db.EntityGroup:
    existing = session.execute(
        select(db.EntityGroup).where(
            db.EntityGroup.project_uid == project_uid,
            db.EntityGroup.entity_type == entity_type,
            db.EntityGroup.name == name,
        )
    ).scalar_one_or_none()
    if existing is not None:
        if existing.deleted_at is None:
            raise HTTPException(status_code=409, detail="A group with this name already exists.")
        existing.description = description
        existing.owner_user_uid = owner_user_uid
        existing.metadata_json = metadata_json
        existing.deleted_at = None
        existing.updated_at = datetime.now(timezone.utc)
        return existing

    group = db.EntityGroup(
        uid=uid or f"eg-{uuid4().hex}",
        project_uid=project_uid,
        name=name,
        description=description,
        entity_type=entity_type,
        owner_user_uid=owner_user_uid,
        metadata_json=metadata_json,
    )
    session.add(group)
    try:
        session.flush()
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="A group with this name already exists.") from exc
    return group


def _tracker_work_group(group: db.EntityGroup) -> dict | None:
    if group.uid.startswith(f"{group.project_uid}:CABLE-PROGRESS:"):
        value = group.metadata_json.get("tracker_work_group")
        if isinstance(value, dict):
            return value
    return None


def _require_manual_membership(group: db.EntityGroup) -> None:
    if _tracker_work_group(group) is not None:
        raise HTTPException(409, "This tracker work group is generated from cable inventory.")


def _record(session, group: db.EntityGroup, *, catalog: bool = False) -> EntityGroupRecord:
    tracker = _tracker_work_group(group) if catalog else None
    members = _members(session, group.uid) if tracker is None else []
    return EntityGroupRecord(
        uid=group.uid,
        project_uid=group.project_uid,
        name=group.name,
        description=group.description,
        entity_type=group.entity_type,
        owner_user_uid=group.owner_user_uid,
        metadata_json=group.metadata_json,
        members=[
            EntityGroupMemberRecord(
                entity_type=member.entity_type,
                entity_uid=member.entity_uid,
                sequence=member.sequence,
                created_at=member.created_at,
            )
            for member in members
        ],
        member_count=len(members) if tracker is None else tracker["member_count"],
        associated_cabinet_uids=_associated_cabinet_uids(session, members) if tracker is None else tracker["cabinet_uids"],
        created_at=group.created_at,
        updated_at=group.updated_at,
    )

def _associated_cabinet_uids(session, members: list[db.EntityGroupMember]) -> list[str]:
    cabinet_uids: set[str] = set()
    members_by_type: dict[str, list[str]] = {}
    for member in members:
        members_by_type.setdefault(member.entity_type, []).append(member.entity_uid)

    cable_uids = members_by_type.get("cable", [])
    if cable_uids:
        member_ids = select(db.EntityGroupMember.entity_uid).where(db.EntityGroupMember.group_uid == members[0].group_uid,
            db.EntityGroupMember.entity_type == "cable")
        endpoints = select(db.Cable.a_port_uid.label("uid")).where(db.Cable.uid.in_(member_ids), db.Cable.deleted_at.is_(None)).union(
            select(db.Cable.z_port_uid.label("uid")).where(db.Cable.uid.in_(member_ids), db.Cable.deleted_at.is_(None))).subquery()
        cabinet_uids.update(session.scalars(select(db.Port.cabinet_uid).join(endpoints, db.Port.uid == endpoints.c.uid).distinct()))

    cabinet_uids.update(members_by_type.get("cabinet", []))

    device_uids = members_by_type.get("device", [])
    if device_uids:
        cabinet_uids.update(
            session.execute(
                select(db.Device.cabinet_uid).where(
                    db.Device.uid.in_(device_uids),
                    db.Device.deleted_at.is_(None),
                )
            ).scalars()
        )

    port_uids = members_by_type.get("port", [])
    if port_uids:
        cabinet_uids.update(
            session.execute(
                select(db.Port.cabinet_uid).where(
                    db.Port.uid.in_(port_uids),
                    db.Port.deleted_at.is_(None),
                )
            ).scalars()
        )

    bundle_uids = members_by_type.get("bundle", [])
    if bundle_uids:
        bundle_cable_rows = session.execute(
            select(db.Cable.a_port_uid, db.Cable.z_port_uid)
            .join(db.CableBundleCable, db.CableBundleCable.cable_uid == db.Cable.uid)
            .where(
                db.CableBundleCable.cable_bundle_uid.in_(bundle_uids),
                db.Cable.deleted_at.is_(None),
            )
        ).all()
        for a_port_uid, z_port_uid in bundle_cable_rows:
            for cabinet_uid in (_cabinet_uid_from_port_uid(a_port_uid), _cabinet_uid_from_port_uid(z_port_uid)):
                if cabinet_uid:
                    cabinet_uids.add(cabinet_uid)

    return sorted(cabinet_uids)


def _cabinet_uid_from_port_uid(port_uid: str | None) -> str | None:
    if not port_uid:
        return None
    parts = port_uid.split(":", 2)
    if len(parts) < 2:
        return None
    return f"{parts[0].upper()}:{parts[1].upper()}"

def _members(session, group_uid: str) -> list[db.EntityGroupMember]:
    return session.execute(
        select(db.EntityGroupMember)
        .where(db.EntityGroupMember.group_uid == group_uid)
        .order_by(db.EntityGroupMember.sequence, db.EntityGroupMember.entity_uid)
    ).scalars().all()


def _replace_members(session, group: db.EntityGroup, member_uids: list[str]) -> None:
    normalized_uids = _normalized_member_uids(group.entity_type, member_uids)
    _validate_members_exist(session, group.project_uid, group.entity_type, normalized_uids)
    track_manual_members(session, group, normalized_uids)
    session.execute(delete(db.EntityGroupMember).where(db.EntityGroupMember.group_uid == group.uid))
    for sequence, entity_uid in enumerate(normalized_uids, start=1):
        session.add(
            db.EntityGroupMember(
                group_uid=group.uid,
                entity_type=group.entity_type,
                entity_uid=entity_uid,
                sequence=sequence,
            )
        )
    try:
        session.flush()
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="A group with this name already exists.") from exc


def _entity_model(entity_type: str) -> type[Any]:
    return entity_model(entity_type)


def _validate_members_exist(session, project_uid: str, entity_type: str, entity_uids: list[str]) -> None:
    if not entity_uids:
        return
    model_map = {
        "cable": db.Cable,
        "cabinet": db.Cabinet,
        "device": db.Device,
        "port": db.Port,
        "bundle": db.CableBundle,
    }
    model_type = model_map[entity_type]
    existing: set[str] = set()
    for start in range(0, len(entity_uids), 10_000):
        existing.update(session.execute(
            select(model_type.uid).where(
                model_type.project_uid == project_uid,
                model_type.uid.in_(entity_uids[start:start + 10_000]),
                model_type.deleted_at.is_(None),
            )
        ).scalars())
    missing = [uid for uid in entity_uids if uid not in existing]
    if missing:
        raise HTTPException(status_code=422, detail=f"Unknown {entity_type} UIDs: {', '.join(missing[:20])}")


def _group_or_404(session, group_uid: str) -> db.EntityGroup:
    group = session.execute(
        select(db.EntityGroup).where(db.EntityGroup.uid == group_uid, db.EntityGroup.deleted_at.is_(None)).with_for_update()
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(status_code=404, detail=f"Entity group '{group_uid}' was not found.")
    return group


def _ensure_user(session, user: AuthUser) -> None:
    existing = session.get(db.User, user.uid)
    if existing is None:
        session.add(db.User(uid=user.uid, display_name=user.display_name or user.uid, role=user.role.value))
    elif existing.role != user.role.value:
        existing.role = user.role.value


def _normalized_member_uids(entity_type: str, member_uids: list[str]) -> list[str]:
    normalized = []
    for uid in member_uids:
        value = uid.strip()
        if not value:
            continue
        if entity_type in {"cable", "cabinet", "device", "port"}:
            value = value.upper()
        normalized.append(value)
    return list(dict.fromkeys(normalized))


def _entity_type(entity_type: str) -> str:
    normalized = entity_type.strip().lower()
    if normalized not in SUPPORTED_ENTITY_TYPES:
        raise HTTPException(status_code=422, detail="entity_type must be one of: cable, cabinet, device, port, bundle.")
    return normalized


def _optional_entity_type(entity_type: str | None) -> str | None:
    return _entity_type(entity_type) if entity_type else None


def _require_postgresql() -> None:
    if not use_postgresql_topology_storage():
        raise HTTPException(status_code=400, detail="Entity groups require PostgreSQL topology storage.")
