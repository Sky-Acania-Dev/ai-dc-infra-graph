from __future__ import annotations

import json
import hashlib
from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import any_, func, select, text

from backend.api.auth import AuthUser, current_user, require_editor, require_manager
from backend.core.config import use_postgresql_topology_storage
from backend.persistence.postgresql.session import session_factory
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.mutations import MutationUser, _ensure_user
from backend.services.cable_milestones import MILESTONES, apply_milestone, record_milestone


router = APIRouter(prefix="/topology/cable-progress", tags=["cable-progress"])

Milestone = Literal["printed", "labeled", "layout", "routed", "patched", "dressed"]


class MilestoneProgress(BaseModel):
    complete: int
    credit: float
    dated_complete: int = 0
    completed_at: datetime | None = None
    updated_at: datetime | None = None


class CableProgressTotals(BaseModel):
    total: int
    milestones: dict[Milestone, MilestoneProgress]


class CableProgressGroup(CableProgressTotals):
    network: str
    connection: str
    hall_a: str
    hall_z: str
    cable_family: str


class CableProgressRow(CableProgressTotals):
    switch_uid: str
    peer_uid: str
    peer_tag: str | None
    fdp_face: str | None
    cable_type: str
    construction_phase: str


class ProgressCellScope(BaseModel):
    project_uid: str = Field(min_length=1, max_length=64)
    network: Literal["front_end", "back_end"]
    connection: str = Field(min_length=1, max_length=32)
    hall: str = Field(default="", max_length=64)
    location: Literal["all", "inside", "cross"] = "all"
    cable_family: Literal["", "ib", "lc", "cat6", "other"] = ""
    switch_uid: str | None = Field(default=None, min_length=1, max_length=256)
    peer_uid: str | None = Field(default=None, min_length=1, max_length=256)
    cable_type: str | None = Field(default=None, min_length=1, max_length=256)
    fdp_face: str | None = Field(default=None, max_length=16)
    construction_phase: str | None = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def normalize_scope(self):
        self.project_uid = self.project_uid.strip().upper()
        if not self.project_uid or (self.location == "inside" and not self.hall):
            raise ValueError("An inside-hall cell requires a hall.")
        if self.location != "inside":
            self.hall = ""
        pair_fields = (self.switch_uid, self.peer_uid, self.cable_type, self.construction_phase)
        if any(value is not None for value in pair_fields) and not all(value is not None for value in pair_fields):
            raise ValueError("Provide every rack-pair field.")
        if self.switch_uid is None and self.fdp_face is not None:
            raise ValueError("An FDP face requires a rack pair.")
        return self


class CellEstimate(BaseModel):
    scope: ProgressCellScope
    milestone: Milestone
    percent: float
    total: int
    scope_token: str
    changed_at: datetime
    reported_by: str


class CableProgressReport(BaseModel):
    groups: list[CableProgressGroup]
    version: int = 0
    scope_token: str = ""
    estimates: list[CellEstimate] = Field(default_factory=list)


class ProgressCellRequest(BaseModel):
    scope: ProgressCellScope
    milestone: Milestone


class ProgressCellReport(CableProgressTotals):
    version: int
    scope_token: str
    estimate: CellEstimate | None = None


class ProgressCellCablesRequest(ProgressCellRequest):
    search: str = Field(default="", max_length=256)
    incomplete_only: bool = False
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=50, ge=1, le=100)


class SaveProgressCell(ProgressCellRequest):
    action: Literal["estimate", "complete", "resolve", "discard"] = "estimate"
    percent: float = Field(default=0, ge=0, le=100, allow_inf_nan=False)
    exception_uids: list[str] = Field(default_factory=list, max_length=250000)
    expected_version: int = Field(ge=0)
    expected_total: int = Field(gt=0)
    scope_token: str = Field(min_length=32, max_length=32)
    request_uid: UUID

    @model_validator(mode="after")
    def validate_action(self):
        if self.percent != round(self.percent, 2):
            raise ValueError("Progress supports up to two decimal places.")
        self.exception_uids = sorted(set(self.exception_uids))
        if self.exception_uids and self.action != "resolve":
            raise ValueError("Exceptions require resolving the cell.")
        return self


class CableProgressPairs(BaseModel):
    rows: list[CableProgressRow]
    row_count: int


class ProgressRackPair(BaseModel):
    source_cabinet_uid: str = Field(min_length=1, max_length=256)
    destination_cabinet_uid: str = Field(min_length=1, max_length=256)
    cable_type: str = Field(min_length=1, max_length=256)


class CableProgressSelection(BaseModel):
    project_uid: str = Field(min_length=1, max_length=64)
    cabinet_uids: list[str] | None = Field(default=None, max_length=5000)
    cable_uids: list[str] | None = Field(default=None, max_length=250000)
    rack_pairs: list[ProgressRackPair] | None = Field(default=None, max_length=25000)

    @model_validator(mode="after")
    def require_one_scope(self):
        if sum(scope is not None for scope in (self.cabinet_uids, self.cable_uids, self.rack_pairs)) != 1:
            raise ValueError("Provide one cabinet, cable, or rack-pair selection.")
        return self


class UpdateSelectionProgress(BaseModel):
    selection: CableProgressSelection
    milestone: Milestone
    percent: float = Field(ge=0, le=100, allow_inf_nan=False)
    side: Literal["a", "z"] | None = None
    network: Literal["front_end", "back_end"] | None = None
    connection: str | None = Field(default=None, min_length=1, max_length=32)
    expected_version: int = Field(ge=0)
    expected_total: int = Field(gt=0)
    scope_token: str = Field(min_length=32, max_length=32)
    request_uid: UUID

    @model_validator(mode="after")
    def validate_milestone(self):
        if self.percent != round(self.percent, 2):
            raise ValueError("Progress supports up to two decimal places.")
        if (self.network is None) != (self.connection is None):
            raise ValueError("Provide both network and connection for a work group.")
        if self.milestone == "patched":
            if self.percent not in (0, 50, 100) or (self.percent == 50 and self.side is None):
                raise ValueError("Patching requires neither end, A end, Z end, or both ends.")
        elif self.milestone != "dressed" and self.percent not in (0, 100):
            raise ValueError("This milestone requires 0 or 100 percent. Use a work group to update a subset.")
        return self


class ConfirmedCellProgress(BaseModel):
    scope: ProgressCellScope
    milestone: Milestone
    total: int
    progress: MilestoneProgress
    estimate: CellEstimate | None = None


class SaveSelectionProgressResponse(BaseModel):
    ok: bool = True
    updated_cables: int
    version: int
    cell_update: ConfirmedCellProgress | None = None


def _classified(selection_filter: str = "") -> str:
    return """
    WITH rack_roles AS (
        SELECT c.uid, r.room_id, c.category, c.layout->>'rack_tag' AS rack_tag,
               CASE WHEN c.category = 'FDP' THEN 'fdp'
                    WHEN c.category ~ '^(HD-GB3|VR-NVL72|R200-)' THEN 'node'
                    ELSE lower(substring(c.category FROM '(?:^|-)(T[0-3])-')) END AS role
        FROM cabinets c JOIN rooms r ON r.uid = c.room_uid
        WHERE c.project_uid = :project
    ), classified AS (
        SELECT c.uid, c.cable_type, c.construction_phase, c.progress, c.current_phase, c.import_status,
               CASE WHEN c.cable_type ~* '^(MPO|MTP|IB|Y|SHUFFLE)' THEN 'ib'
                    WHEN c.cable_type ~* '^LC' THEN 'lc'
                    WHEN c.cable_type ~* '^CAT[ -]?6' THEN 'cat6'
                    ELSE 'other' END AS cable_family,
               least(a.room_id, z.room_id) AS hall_a, greatest(a.room_id, z.room_id) AS hall_z,
               CASE WHEN c.construction_phase = 'RoCE' THEN 'back_end'
                    ELSE 'front_end' END AS network,
               CASE WHEN a.role IS NULL OR z.role IS NULL THEN 'other'
                    WHEN a.role LIKE 't_' AND z.role LIKE 't_' THEN greatest(a.role, z.role) || '-' || least(a.role, z.role)
                    WHEN a.role LIKE 't_' THEN a.role || '-' || z.role
                    WHEN z.role LIKE 't_' THEN z.role || '-' || a.role
                    ELSE least(a.role, z.role) || '-' || greatest(a.role, z.role) END AS connection,
               CASE WHEN direction.a_first THEN a.uid ELSE z.uid END AS switch_uid,
               CASE WHEN direction.a_first THEN z.uid ELSE a.uid END AS peer_uid,
               CASE WHEN direction.a_first THEN z.rack_tag ELSE a.rack_tag END AS peer_tag,
               CASE WHEN direction.a_first THEN pz.position->>'fdp_face' ELSE pa.position->>'fdp_face' END AS fdp_face
        FROM cables c
        JOIN ports pa ON pa.uid = c.a_port_uid
        JOIN ports pz ON pz.uid = c.z_port_uid
        JOIN rack_roles a ON a.uid = pa.cabinet_uid
        JOIN rack_roles z ON z.uid = pz.cabinet_uid
        CROSS JOIN LATERAL (SELECT z.category = 'FDP' OR (a.category <> 'FDP' AND a.uid <= z.uid) AS a_first) direction
        WHERE c.project_uid = :project AND c.deleted_at IS NULL
    """ + selection_filter + "\n    )\n"


CLASSIFIED = _classified()

MILESTONE_LINKS = """
    , tracker_scopes AS (
        SELECT i.uid AS source_uid,
               CASE WHEN s.face IS NULL THEN least(s.a, s.z) ELSE s.a END AS switch_uid,
               CASE WHEN s.face IS NULL THEN greatest(s.a, s.z) ELSE s.z END AS peer,
               coalesce(s.face, '') AS face, s.marks
        FROM source_imports i
        CROSS JOIN LATERAL jsonb_to_recordset(CASE WHEN jsonb_typeof(i.summary->'scopes') = 'array'
            THEN i.summary->'scopes' END) AS s(a text, z text, face text, marks jsonb)
        WHERE i.project_uid = :project AND i.source_type = 'cable_progress_tracker'
          AND (s.marks ? 'printed' OR s.marks ? 'layout')
    ), tracker_evidence AS (
        SELECT c.uid, bool_or(s.marks ? 'printed') AS printed, bool_or(s.marks ? 'layout') AS layout
        FROM tracker_scopes s
        JOIN classified c ON c.switch_uid = s.switch_uid
            AND (CASE WHEN c.fdp_face IS NULL THEN c.peer_uid ELSE c.peer_tag END) = s.peer
            AND coalesce(c.fdp_face, '') = s.face
        JOIN operation_log o ON o.source_uid = s.source_uid AND o.entity_type = 'cable' AND o.entity_uid = c.uid
            AND o.project_uid = :project AND o.source_type = 'cable_progress_tracker'
        GROUP BY c.uid
    ), milestone_records AS (
        SELECT m.cable_uid, jsonb_object_agg(m.milestone, jsonb_build_object(
            'percent', m.percent, 'changed_at', m.changed_at, 'completed_at', m.completed_at)) AS records
        FROM cable_milestones m JOIN classified c ON c.uid = m.cable_uid GROUP BY m.cable_uid
    ), link_progress_base AS (
        SELECT c.*,
            (coalesce(t.printed, false) OR c.progress->>'printed' = 'complete')::int AS base_printed,
            (coalesce(t.layout, false) OR c.progress->>'layout' = 'complete')::int AS base_layout,
            (c.progress->>'labeled' = 'complete' OR (
                c.current_phase->>'name' = 'preparation' AND
                c.current_phase #>> '{task_values,preparation,value}' = 'labeled'
            ))::int AS base_labeled,
            (c.progress->>'pulled' = 'complete' OR c.import_status IN ('Cable Is Ran: Complete', 'Cable Is Ran: Not Terminated') OR (
                c.current_phase->>'name' = 'preparation' AND
                c.current_phase #>> '{task_values,preparation,value}' = 'pulled'
            ))::int AS base_routed,
            CASE WHEN c.current_phase->>'name' = 'validation' THEN 1.0 ELSE (
                coalesce((c.current_phase #>> '{task_values,a_side,value}' IN ('terminated', 'dressed'))::int,
                         (c.progress->>'a_side_terminated' = 'complete')::int, 0) +
                coalesce((c.current_phase #>> '{task_values,z_side,value}' IN ('terminated', 'dressed'))::int,
                         (c.progress->>'z_side_terminated' = 'complete')::int, 0)
            ) / 2.0 END AS base_patched,
            CASE WHEN c.current_phase->>'name' = 'validation' THEN 1.0
                 WHEN jsonb_typeof(c.current_phase #> '{task_values,routing_dress,value}') = 'number' THEN
                     greatest(0, least(100, (c.current_phase #>> '{task_values,routing_dress,value}')::numeric)) / 100.0
                 WHEN c.progress->>'dressed' = 'complete' THEN 1.0 ELSE 0.0 END AS base_dressed
        FROM classified c LEFT JOIN tracker_evidence t ON t.uid = c.uid
    )
"""

MILESTONE_LINKS += ", link_progress AS (SELECT c.*, " + ", ".join(
    f"coalesce((m.records->'{key}'->>'percent')::numeric / 100, c.base_{key}, 0) AS {key}, "
    f"(m.records->'{key}'->>'changed_at')::timestamptz AS {key}_updated_at, "
    f"(m.records->'{key}'->>'completed_at')::timestamptz AS {key}_completed_at"
    for key in MILESTONES
) + " FROM link_progress_base c LEFT JOIN milestone_records m ON m.cable_uid = c.uid)\n"

LINKS = CLASSIFIED + MILESTONE_LINKS

TOTALS = """
           count(*) AS total,
           count(*) FILTER (WHERE printed = 1) AS printed,
           count(*) FILTER (WHERE labeled = 1) AS labeled,
           count(*) FILTER (WHERE layout = 1) AS layout,
           count(*) FILTER (WHERE routed = 1) AS routed,
           count(*) FILTER (WHERE patched = 1) AS patched,
           count(*) FILTER (WHERE dressed = 1) AS dressed,
           sum(patched) AS patched_credit, sum(dressed) AS dressed_credit
"""
TOTALS += ", " + ", ".join(
    f"count(*) FILTER (WHERE {key} = 1 AND {key}_completed_at IS NOT NULL) AS {key}_dated_complete, "
    f"max({key}_completed_at) FILTER (WHERE {key} = 1) AS {key}_completed_at, "
    f"max({key}_updated_at) AS {key}_updated_at"
    for key in MILESTONES
)

REPORT_TOTALS = f"""
    SELECT network, connection, hall_a, hall_z, cable_family, {TOTALS},
           (SELECT coalesce(max(id), 0) FROM operation_log WHERE project_uid = :project) AS version,
           (SELECT md5(string_agg(uid, chr(10) ORDER BY uid COLLATE "C")) FROM classified) AS scope_token
    FROM link_progress GROUP BY network, connection, hall_a, hall_z, cable_family
    ORDER BY network, connection, hall_a, hall_z, cable_family
"""

REPORT = text(LINKS + REPORT_TOTALS)

PAIRS = text(LINKS + f"""
    , pair_totals AS MATERIALIZED (
        SELECT network, connection, cable_family, hall_a, hall_z, switch_uid, peer_uid, peer_tag,
               fdp_face, cable_type, construction_phase, {TOTALS}
        FROM link_progress GROUP BY network, connection, cable_family, hall_a, hall_z,
            switch_uid, peer_uid, peer_tag, fdp_face, cable_type, construction_phase
    )
    SELECT *, count(*) OVER () AS row_count FROM pair_totals
    WHERE network = :network AND connection = :connection
      AND (:cable_family = '' OR cable_family = :cable_family)
      AND (:hall = '' OR :hall IN (hall_a, hall_z))
      AND (:location = 'all' OR (hall_a = hall_z) = (:location = 'inside'))
    ORDER BY switch_uid, peer_uid, fdp_face, cable_type, construction_phase
    LIMIT :limit OFFSET :offset
""")


def _fetch_rows(query, *, project: str, **filters):
    if not use_postgresql_topology_storage():
        raise HTTPException(503, "Cable Progress requires the PostgreSQL topology database.")
    params = {"project": project.strip().upper(), **filters}
    with session_factory()() as session, session.begin():
        session.execute(text("SET LOCAL max_parallel_workers_per_gather = 0"))
        session.execute(text("SET LOCAL work_mem = '32MB'"))
        return session.execute(query, params).mappings().all()


def _milestones(row):
    return {name: MilestoneProgress(complete=row[name], credit=row.get(f"{name}_credit", row[name]) or 0,
                                   dated_complete=row.get(f"{name}_dated_complete", 0),
                                   completed_at=row.get(f"{name}_completed_at"), updated_at=row.get(f"{name}_updated_at"))
            for name in ("printed", "labeled", "layout", "routed", "patched", "dressed")}


@router.get("", response_model=CableProgressReport)
def cable_progress_report(
    project_uid: str = Query(min_length=1, max_length=64),
    user: AuthUser = Depends(current_user),
) -> CableProgressReport:
    report = _report(_fetch_rows(REPORT, project=project_uid))
    with session_factory()() as session:
        if not report.groups:
            report.version = session.scalar(select(func.coalesce(func.max(db.OperationLog.id), 0)).where(
                db.OperationLog.project_uid == project_uid.strip().upper()))
        report.estimates = [_estimate_payload(row) for row in session.scalars(select(db.CableProgressEstimate).where(
            db.CableProgressEstimate.project_uid == project_uid.strip().upper()))]
    return report


@router.post("/selection", response_model=CableProgressReport)
def cable_progress_selection(
    selection: CableProgressSelection,
    user: AuthUser = Depends(current_user),
) -> CableProgressReport:
    if not (selection.cabinet_uids or selection.cable_uids or selection.rack_pairs):
        return CableProgressReport(groups=[])
    scope, params = _selection_scope(selection)
    query = text(_classified(scope) + MILESTONE_LINKS + REPORT_TOTALS)
    return _report(_fetch_rows(query, project=selection.project_uid, **params))


def _report(rows):
    return CableProgressReport(groups=[CableProgressGroup(**row, milestones=_milestones(row)) for row in rows],
                               version=rows[0].version if rows else 0,
                               scope_token=rows[0].scope_token if rows else "")


def _selection_scope(selection):
    if selection.cabinet_uids is not None:
        scope = """
            AND (c.a_port_uid IN (SELECT uid FROM ports WHERE cabinet_uid = ANY(:cabinet_uids))
                 OR c.z_port_uid IN (SELECT uid FROM ports WHERE cabinet_uid = ANY(:cabinet_uids)))
        """
        params = {"cabinet_uids": list(set(selection.cabinet_uids))}
    elif selection.cable_uids is not None:
        scope = "AND c.uid = ANY(:cable_uids)"
        params = {"cable_uids": list(set(selection.cable_uids))}
    else:
        scope = """
            AND c.cable_type = ANY(:cable_types)
            AND (least(a.uid, z.uid), greatest(a.uid, z.uid), c.cable_type) IN (
                SELECT least(p.source_cabinet_uid, p.destination_cabinet_uid),
                       greatest(p.source_cabinet_uid, p.destination_cabinet_uid), p.cable_type
                FROM jsonb_to_recordset(CAST(:rack_pairs AS jsonb)) AS p(
                    source_cabinet_uid text, destination_cabinet_uid text, cable_type text)
            )
        """
        params = {"rack_pairs": json.dumps([pair.model_dump() for pair in selection.rack_pairs]),
                  "cable_types": list({pair.cable_type for pair in selection.rack_pairs})}
    return scope, params


def _write_milestones(session, *, project, cables, targets, milestone, percentages, user, when, request_uid, side=None):
    records = {record.cable_uid: record for record in session.scalars(select(db.CableMilestone).where(
        db.CableMilestone.cable_uid == any_(list(targets)), db.CableMilestone.milestone == milestone)).all()}
    operations = []
    for cable in cables:
        percent = percentages[cable.uid]
        old_side = (cable.current_phase or {}).get("task_values", {}).get((side or "a") + "_side", {}).get("value")
        result = record_milestone(session, cable.uid, milestone, percent,
            previous_percent=targets[cable.uid].credit * 100, user_uid=user.uid, when=when,
            force=milestone == "patched" and percent == 50 and side is not None
                  and old_side not in ("terminated", "dressed"), record=records.get(cable.uid))
        if result is None:
            continue
        before = {"progress": dict(cable.progress or {}), "current_phase": cable.current_phase,
                  "milestones": {milestone: result[0]}}
        apply_milestone(cable, milestone, percent, side)
        cable.updated_at = when
        operations.append(db.OperationLog(project_uid=project, entity_type="cable", entity_uid=cable.uid,
            operation_type="update", operation_group_uid=request_uid, source_type="cable_progress_dashboard",
            source_uid=request_uid, user_uid=user.uid, user_role=user.role.value, created_at=when,
            before=before, after={"progress": cable.progress, "current_phase": cable.current_phase,
                                  "milestones": {milestone: result[1]}}))
    session.add_all(operations)
    session.flush()
    return len(operations)


@router.patch("/selection", response_model=SaveSelectionProgressResponse)
def save_selection_progress(request: UpdateSelectionProgress, user: AuthUser = Depends(current_user)):
    require_editor(user)
    if not use_postgresql_topology_storage():
        raise HTTPException(503, "Cable Progress requires PostgreSQL.")
    project = request.selection.project_uid.strip().upper()
    request_uid = str(request.request_uid)
    fingerprint = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
    with session_factory()() as session, session.begin():
        session.execute(text("SET LOCAL max_parallel_workers_per_gather = 0"))
        session.execute(text("SET LOCAL work_mem = '32MB'"))
        session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:request_uid))"), {"request_uid": request_uid})
        saved = session.scalar(select(db.OperationLog).where(
            db.OperationLog.project_uid == project, db.OperationLog.source_type == "cable_progress_dashboard",
            db.OperationLog.entity_type == "cable_progress_selection", db.OperationLog.source_uid == request_uid))
        if saved:
            if saved.source_operator != fingerprint or saved.user_uid != user.uid:
                raise HTTPException(409, "This save identifier belongs to a different update.")
            return SaveSelectionProgressResponse(updated_cables=saved.after["updated_cables"], version=saved.id)
        scope, params = _selection_scope(request.selection)
        params["project"] = project
        rows = session.execute(text(_classified(scope) + MILESTONE_LINKS +
                                    " SELECT uid, network, connection, " + request.milestone + " AS credit FROM link_progress"), params).mappings().all()
        token = hashlib.md5("\n".join(sorted(row.uid for row in rows)).encode()).hexdigest()
        if token != request.scope_token:
            raise HTTPException(409, "The selected cable inventory changed. Refresh before saving.")
        targets = {row.uid: row for row in rows if request.network is None or
                   (row.network == request.network and row.connection == request.connection)}
        if len(targets) != request.expected_total:
            raise HTTPException(409, "The number of selected cables changed. Refresh before saving.")
        cables = session.scalars(select(db.Cable).where(
            db.Cable.project_uid == project, db.Cable.deleted_at.is_(None), db.Cable.uid == any_(list(targets))
        ).order_by(db.Cable.uid).with_for_update()).all()
        changed = session.scalar(select(func.count()).select_from(db.OperationLog).where(
            db.OperationLog.project_uid == project, db.OperationLog.entity_type == "cable",
            db.OperationLog.entity_uid == any_(list(targets)), db.OperationLog.id > request.expected_version))
        if len(cables) != len(targets) or changed:
            raise HTTPException(409, "Progress changed since this dashboard was loaded. Refresh before saving.")
        _ensure_user(session, MutationUser(uid=user.uid, role=user.role.value, display_name=user.display_name))
        when = datetime.now(timezone.utc)
        updated = _write_milestones(session, project=project, cables=cables, targets=targets, milestone=request.milestone,
            percentages={uid: request.percent for uid in targets}, side=request.side, user=user, when=when, request_uid=request_uid)
        receipt = db.OperationLog(project_uid=project, entity_type="cable_progress_selection", entity_uid=request_uid,
            operation_type="update", operation_group_uid=request_uid, source_type="cable_progress_dashboard",
            source_uid=request_uid, source_operator=fingerprint, user_uid=user.uid, user_role=user.role.value,
            before={}, after={"updated_cables": updated, "milestone": request.milestone, "percent": request.percent}, created_at=when)
        session.add(receipt)
        session.flush()
        return SaveSelectionProgressResponse(updated_cables=updated, version=receipt.id)


def _cell_key(scope):
    return hashlib.sha256(json.dumps(scope.model_dump(), sort_keys=True).encode()).hexdigest()


def _cell_links(scope):
    # Restrict the milestone/evidence joins to this cell before aggregating.
    filters = """network = :network AND connection = :connection
        AND (:cable_family = '' OR cable_family = :cable_family)
        AND (:location <> 'inside' OR (hall_a = :hall AND hall_z = :hall))
        AND (:location <> 'cross' OR hall_a <> hall_z)"""
    if scope.switch_uid is not None:
        filters += """ AND switch_uid = :switch_uid AND peer_uid = :peer_uid AND cable_type = :cable_type
            AND construction_phase = :construction_phase AND fdp_face IS NOT DISTINCT FROM :fdp_face"""
    sql = _classified().replace("classified AS (", "project_links AS (", 1)
    sql += ", classified AS (SELECT * FROM project_links WHERE " + filters + ")\n" + MILESTONE_LINKS
    return sql, {"project": scope.project_uid, **scope.model_dump(exclude={"project_uid"})}


def _estimate_payload(estimate):
    if estimate is None:
        return None
    return CellEstimate(scope=estimate.scope, milestone=estimate.milestone, percent=estimate.percent,
        total=estimate.total, scope_token=estimate.scope_token, changed_at=estimate.changed_at, reported_by=estimate.reported_by)


def _cell_estimate(session, request):
    return session.get(db.CableProgressEstimate, (request.scope.project_uid, _cell_key(request.scope), request.milestone))


def _confirmed_cell_progress(request, rows, percentages, when, estimate):
    complete, credit, dated_complete = 0, Decimal(0), 0
    completion_dates, update_dates = [], []
    for row in rows:
        percent = percentages.get(row.uid, row.credit * 100)
        changed = percent != row.credit * 100
        credit += Decimal(str(percent)) / 100
        if changed or row.updated_at:
            update_dates.append(when if changed else row.updated_at)
        if percent == 100:
            complete += 1
            completed_at = when if changed else row.completed_at
            if completed_at:
                dated_complete += 1
                completion_dates.append(completed_at)
    return ConfirmedCellProgress(scope=request.scope, milestone=request.milestone, total=len(rows), estimate=estimate,
        progress=MilestoneProgress(complete=complete, credit=credit, dated_complete=dated_complete,
            completed_at=max(completion_dates, default=None), updated_at=max(update_dates, default=None)))


@router.post("/cell", response_model=ProgressCellReport)
def progress_cell(request: ProgressCellRequest, user: AuthUser = Depends(current_user)):
    sql, params = _cell_links(request.scope)
    rows = _fetch_rows(text(sql + f""" SELECT {TOTALS},
        (SELECT coalesce(max(id), 0) FROM operation_log WHERE project_uid = :project) AS version,
        coalesce((SELECT md5(string_agg(uid, chr(10) ORDER BY uid COLLATE "C")) FROM classified), md5('')) AS scope_token
        FROM link_progress"""), project=request.scope.project_uid, **{k: v for k, v in params.items() if k != "project"})
    row = rows[0]
    with session_factory()() as session:
        estimate = _estimate_payload(_cell_estimate(session, request))
    return ProgressCellReport(total=row.total, milestones=_milestones(row), version=row.version,
                              scope_token=row.scope_token, estimate=estimate)


@router.post("/cell/cables")
def progress_cell_cables(request: ProgressCellCablesRequest, user: AuthUser = Depends(current_user)):
    sql, params = _cell_links(request.scope)
    params.update(search="%" + request.search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%",
                  incomplete=request.incomplete_only, limit=request.limit, offset=request.offset)
    # Join endpoint details only within this cell. Selected exceptions are kept by UID across pages in the UI.
    rows = _fetch_rows(text(sql + f""", matches AS (
        SELECT p.uid, c.a_port_uid, c.z_port_uid, a.cabinet_uid AS a_cabinet_uid, z.cabinet_uid AS z_cabinet_uid,
               c.a_label_text AS a_label, c.z_label_text AS z_label, p.cable_type, p.{request.milestone} * 100 AS percent
        FROM link_progress p JOIN cables c ON c.uid = p.uid
        JOIN ports a ON a.uid = c.a_port_uid JOIN ports z ON z.uid = c.z_port_uid
        WHERE (NOT :incomplete OR p.{request.milestone} < 1)
          AND (p.uid ILIKE :search OR c.a_port_uid ILIKE :search OR c.z_port_uid ILIKE :search
               OR c.a_label_text ILIKE :search OR c.z_label_text ILIKE :search)
    ) SELECT (SELECT count(*) FROM matches) AS total,
        coalesce((SELECT jsonb_agg(to_jsonb(page)) FROM (SELECT * FROM matches ORDER BY uid LIMIT :limit OFFSET :offset) page), '[]') AS rows
    """), project=request.scope.project_uid, **{k: v for k, v in params.items() if k != "project"})
    return {"total": rows[0].total, "rows": rows[0].rows}


@router.patch("/cell", response_model=SaveSelectionProgressResponse)
def save_progress_cell(request: SaveProgressCell, user: AuthUser = Depends(current_user)):
    require_editor(user)
    if request.action == "resolve":
        require_manager(user)
    if not use_postgresql_topology_storage():
        raise HTTPException(503, "Cable Progress requires PostgreSQL.")
    project, key, request_uid = request.scope.project_uid, _cell_key(request.scope), str(request.request_uid)
    entity_uid = key + ":" + request.milestone
    fingerprint = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
    with session_factory()() as session, session.begin():
        session.execute(text("SET LOCAL max_parallel_workers_per_gather = 0"))
        session.execute(text("SET LOCAL work_mem = '32MB'"))
        session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": request_uid})
        saved = session.scalar(select(db.OperationLog).where(db.OperationLog.project_uid == project,
            db.OperationLog.source_type == "cable_progress_dashboard", db.OperationLog.entity_type == "cable_progress_cell",
            db.OperationLog.source_uid == request_uid))
        if saved:
            if saved.source_operator != fingerprint or saved.user_uid != user.uid:
                raise HTTPException(409, "This save identifier belongs to a different update.")
            return SaveSelectionProgressResponse(updated_cables=saved.after["updated_cables"], version=saved.id,
                                                 cell_update=saved.after.get("cell_update"))
        session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": project + ":" + entity_uid})
        sql, params = _cell_links(request.scope)
        rows = session.execute(text(sql + f"SELECT uid, {request.milestone} AS credit, "
            f"{request.milestone}_completed_at AS completed_at, {request.milestone}_updated_at AS updated_at FROM link_progress"), params).mappings().all()
        token = hashlib.md5("\n".join(sorted(row.uid for row in rows)).encode()).hexdigest()
        targets = {row.uid: row for row in rows}
        if len(targets) != request.expected_total or token != request.scope_token:
            raise HTTPException(409, "The selected cable inventory changed. Refresh before saving.")
        if not set(request.exception_uids).issubset(targets):
            raise HTTPException(422, "An exception is outside this cell.")
        resolve = request.action in ("complete", "resolve")
        cables = session.scalars(select(db.Cable).where(db.Cable.project_uid == project, db.Cable.deleted_at.is_(None),
            db.Cable.uid == any_(list(targets))).order_by(db.Cable.uid).with_for_update()).all() if resolve else []
        changed = session.scalar(select(func.count()).select_from(db.OperationLog).where(
            db.OperationLog.project_uid == project, db.OperationLog.id > request.expected_version,
            ((db.OperationLog.entity_type == "cable") & (db.OperationLog.entity_uid == any_(list(targets)))) |
            ((db.OperationLog.entity_type == "cable_progress_cell") & (db.OperationLog.entity_uid == entity_uid))))
        if changed or (resolve and len(cables) != len(targets)):
            raise HTTPException(409, "Progress changed since this cell was loaded. Refresh before saving.")
        _ensure_user(session, MutationUser(uid=user.uid, role=user.role.value, display_name=user.display_name))
        when = datetime.now(timezone.utc)
        estimate = _cell_estimate(session, request)
        before = _estimate_payload(estimate)
        updated = 0
        percentages = {}
        if resolve:
            exceptions = set(request.exception_uids)
            # Preserve partial progress on unfinished exceptions; reopen an exception recorded complete.
            percentages = {uid: (row.credit * 100 if row.credit < 1 else 0) if uid in exceptions else 100
                           for uid, row in targets.items()}
            updated = _write_milestones(session, project=project, cables=cables, targets=targets, milestone=request.milestone,
                percentages=percentages, user=user, when=when, request_uid=request_uid)
        if resolve or request.action == "discard":
            if estimate:
                session.delete(estimate)
            after_estimate = None
        else:
            if estimate is None:
                estimate = db.CableProgressEstimate(project_uid=project, cell_key=key, milestone=request.milestone)
                session.add(estimate)
            estimate.scope = request.scope.model_dump()
            estimate.percent, estimate.total, estimate.scope_token = request.percent, len(targets), token
            estimate.changed_at, estimate.reported_by = when, user.uid
            after_estimate = _estimate_payload(estimate).model_dump(mode="json")
        cell_update = _confirmed_cell_progress(request, rows, percentages, when, after_estimate)
        receipt = db.OperationLog(project_uid=project, entity_type="cable_progress_cell", entity_uid=entity_uid,
            operation_type="update", operation_group_uid=request_uid, source_type="cable_progress_dashboard",
            source_uid=request_uid, source_operator=fingerprint, user_uid=user.uid, user_role=user.role.value, created_at=when,
            before={"estimate": before.model_dump(mode="json") if before else None},
            after={"estimate": after_estimate, "scope": request.scope.model_dump(), "milestone": request.milestone,
                   "action": request.action, "exception_uids": request.exception_uids,
                   "updated_cables": updated, "cell_update": cell_update.model_dump(mode="json")})
        session.add(receipt)
        session.flush()
        return SaveSelectionProgressResponse(updated_cables=updated, version=receipt.id, cell_update=cell_update)


@router.get("/rack-pairs", response_model=CableProgressPairs)
def cable_progress_pairs(
    project_uid: str = Query(min_length=1, max_length=64),
    network: Literal["front_end", "back_end", "management"] = Query(),
    connection: str = Query(min_length=1, max_length=32),
    hall: str = Query(default="", max_length=64),
    location: Literal["all", "inside", "cross"] = "all",
    cable_family: Literal["", "ib", "lc", "cat6", "other"] = "",
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=100),
    user: AuthUser = Depends(current_user),
) -> CableProgressPairs:
    # Older clients can still request the former management group.
    if network == "management":
        network = "front_end"
    rows = _fetch_rows(PAIRS, project=project_uid, network=network, connection=connection,
                       hall=hall, location=location, cable_family=cable_family, offset=offset, limit=limit)
    return CableProgressPairs(row_count=rows[0].row_count if rows else 0,
                              rows=[CableProgressRow(**row, milestones=_milestones(row)) for row in rows])
