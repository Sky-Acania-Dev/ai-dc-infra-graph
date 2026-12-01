"""Assign LBB01 FDP rack tags and positions, and re-link the 10.21 planned circuits."""

from __future__ import annotations

import argparse
import json

from sqlalchemy import exists, or_, select, text, update

from import_lbb01_fdp_design import (
    FDP_CIRCUITS_PER_TAB, PROJECT, RACKS_BY_POD, SOURCE_UID,
    _design_hash, _fdp_rack_uid, _rack_layout,
)
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.routing_models import RoutingCabinetAttachment
from backend.persistence.postgresql.session import session_factory


def _pod_slots(rack_ids: tuple[str, ...]) -> set[str]:
    hall, number = rack_ids[0].split(":")
    first_slot = (int(number) - 1) // 10 * 10 + 1
    return {f"{hall}:{slot:03d}" for slot in range(first_slot, first_slot + 10)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Commit the validated layout. Default is read-only.")
    args = parser.parse_args()
    positions = {
        uid: (f"FDP-{pod}{number}", "provided" if pod in {"A", "C"} else "inferred")
        for pod, ids in RACKS_BY_POD.items() for number, uid in enumerate(ids, 1)
    }
    row_slots = {pod: _pod_slots(ids) for pod, ids in RACKS_BY_POD.items()}
    slots = set.union(*row_slots.values())

    with session_factory()() as session, session.begin():
        query = select(db.Cabinet).where(
            db.Cabinet.project_uid == PROJECT, db.Cabinet.uid.in_(slots), db.Cabinet.deleted_at.is_(None),
        )
        if args.apply:
            session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:uid))"), {"uid": SOURCE_UID})
            query = query.order_by(db.Cabinet.uid).with_for_update()
        else:
            session.execute(text("SET TRANSACTION READ ONLY"))
        cabinets = {cabinet.uid: cabinet for cabinet in session.scalars(query)}
        if cabinets.keys() != slots:
            raise ValueError(f"Missing FDP-row slots: {sorted(slots - cabinets.keys())}")
        for pod, ids in row_slots.items():
            rack_positions = RACKS_BY_POD[pod]
            columns = [cabinets[uid].source_col for uid in rack_positions]
            rows = {cabinets[uid].source_row for uid in ids}
            if not set(rack_positions) <= ids or None in columns or None in rows or len(rows) != 1:
                raise ValueError(f"FDP pod {pod} does not match the expected OVERHEAD row")
            if abs(columns[1] - columns[0]) != 3 or columns[2] - columns[1] != columns[1] - columns[0]:
                raise ValueError(f"FDP pod {pod} does not match the expected slot spacing")

        changed_slots = {uid for uid, cabinet in cabinets.items() if cabinet.category != ("FDP" if uid in positions else "N/A")}
        for uid in changed_slots:
            cabinet = cabinets[uid]
            if cabinet.category not in {"FDP-B1", "FDP", "U", "RES", "N/A"} or cabinet.lifecycle_status not in {"not_installed", "not_planned"}:
                raise ValueError(f"Unexpected cabinet category or status at {uid}")
        if session.scalar(select(or_(
            exists().where(db.Port.cabinet_uid.in_(changed_slots), db.Port.deleted_at.is_(None)),
            exists().where(db.Device.cabinet_uid.in_(changed_slots), db.Device.deleted_at.is_(None)),
            exists().where(RoutingCabinetAttachment.cabinet_uid.in_(changed_slots)),
        ))):
            raise ValueError("An FDP-row slot being reassigned has a live device, port, or routing attachment")

        source = session.get(db.SourceImport, SOURCE_UID)
        if source is None or source.project_uid != PROJECT or source.source_type != "fdp_circuit_design":
            raise ValueError("The LBB01 10.21 planned design was not found")
        table = db.FdpCircuitDesign.__table__
        records = [dict(row) for row in session.execute(select(table).where(
            table.c.source_import_uid == SOURCE_UID,
        ).order_by(table.c.source_sheet, table.c.source_row)).mappings()]
        if len(records) != 2 * FDP_CIRCUITS_PER_TAB or _design_hash(records) != source.summary.get("design_sha256"):
            raise ValueError("The saved planned circuit rows do not match the imported revision")

        updates = []
        for record in records:
            a_rack = _fdp_rack_uid(record["a_fdp_port"])
            z_rack = _fdp_rack_uid(record["z_fdp_port"])
            if (a_rack, z_rack) != (record["a_fdp_rack_uid"], record["z_fdp_rack_uid"]):
                changes = {"a_fdp_rack_uid": a_rack, "z_fdp_rack_uid": z_rack}
                record.update(changes)
                updates.append({"source_import_uid": SOURCE_UID, "cable_uid": record["cable_uid"], **changes})

        if updates and source.summary.get("status") == "installed":
            raise ValueError("An installed FDP port must be moved together with its live connection")

        if args.apply:
            for uid, cabinet in cabinets.items():
                layout = dict(cabinet.layout)
                if uid in positions:
                    layout["rack_tag"], layout["fdp_position_basis"] = positions[uid]
                    if cabinet.lifecycle_status == "not_planned":
                        cabinet.lifecycle_status = "not_installed"
                    cabinet.category = "FDP"
                else:
                    layout.pop("rack_tag", None)
                    layout.pop("fdp_position_basis", None)
                    cabinet.category = "N/A"
                    cabinet.lifecycle_status = "not_planned"
                cabinet.layout = layout
            if updates:
                session.execute(update(db.FdpCircuitDesign), updates)
            session.flush()
            source.summary = {**source.summary, "rack_layout": _rack_layout(session), "design_sha256": _design_hash(records)}

    print(json.dumps({
        "applied": args.apply,
        "fdp_racks": {tag: uid for uid, (tag, _) in positions.items()},
        "na_slots": len(slots - positions.keys()),
        "reassigned_circuits": len(updates),
    }, indent=2))


if __name__ == "__main__":
    main()
