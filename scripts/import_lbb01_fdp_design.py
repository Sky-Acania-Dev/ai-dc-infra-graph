"""Validate and stage the LBB01 10.21 Spine-to-Core FDP design in PostgreSQL."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import date
from pathlib import Path

from openpyxl import load_workbook
from sqlalchemy import insert, select, text

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.ingest.cleaners.lbb01 import _normalize_lbb_loc_cab_ru
from backend.ingest.cutsheet import parse_loc_cab_ru
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.session import session_factory


PROJECT = "LBB01"
SOURCE_UID = "LBB01:FDP-DESIGN:2026-10-21"
SOURCE_VERSION = "Lubbanon Core to Spine 10.21 FDP design"
CIRCUITS_PER_TAB = 32_768
FDP_CIRCUITS_PER_TAB = 16_384
RACKS_BY_POD = {
    "A": ("DH1-1:883", "DH1-1:886", "DH1-1:889"),
    "B": ("DH1-1:898", "DH1-1:895", "DH1-1:892"),
    "C": ("DH1-2:228", "DH1-2:225", "DH1-2:222"),
    "D": ("DH1-2:233", "DH1-2:236", "DH1-2:239"),
    "E": ("DH1-3:448", "DH1-3:445", "DH1-3:442"),
    "F": ("DH1-3:453", "DH1-3:456", "DH1-3:459"),
    "G": ("DH1-3:1243", "DH1-3:1246", "DH1-3:1249"),
    "H": ("DH1-3:1258", "DH1-3:1255", "DH1-3:1252"),
}
PORT_LABEL = re.compile(r"dh1-fdp-([a-h])-([1-3])[bw]-[1-9][0-9]*-port[0-9]{3}")


def _port_uid(location: str, port: str) -> str:
    loc = parse_loc_cab_ru(_normalize_lbb_loc_cab_ru(location))
    return f"{loc.data_hall_id}:{loc.cabinet_id}:{loc.rack_unit}:{port}"


def _fdp_rack_uid(label: str) -> str:
    match = PORT_LABEL.fullmatch(label)
    if not match:
        raise ValueError(f"Unexpected FDP label {label!r}")
    pod, rack_number = match.groups()
    return RACKS_BY_POD[pod.upper()][int(rack_number) - 1]


def _sheet_design(sheet, source_sheet: str) -> dict[tuple[str, str], dict | None]:
    rows = sheet.iter_rows(values_only=True)
    headers = next(rows)
    columns = {name: [i for i, header in enumerate(headers) if header == name] for name in (
        "A-LOC:CAB:RU", "A-PORT", "Z-LOC:CAB:RU", "Z-PORT", "A-OPTIC", "Z-OPTIC", "A-FDP", "Z-FDP", "CABLE",
    )}
    missing = [name for name, indexes in columns.items() if not indexes]
    if missing:
        raise ValueError(f"{source_sheet} is missing columns {missing}")

    circuits = {}
    fdp_count = 0
    for row_number, row in enumerate(rows, start=2):
        def value(name: str) -> str:
            values = {str(row[i] or "").strip() if i < len(row) else "" for i in columns[name]}
            if len(values) != 1:
                raise ValueError(f"{source_sheet} row {row_number} has conflicting {name} cells")
            return values.pop()

        a_loc, a_port, z_loc, z_port = (value(name) for name in ("A-LOC:CAB:RU", "A-PORT", "Z-LOC:CAB:RU", "Z-PORT"))
        if not any((a_loc, a_port, z_loc, z_port)):
            continue
        if not all((a_loc, a_port, z_loc, z_port)):
            raise ValueError(f"{source_sheet} row {row_number} has incomplete switch endpoints")
        key = (_port_uid(a_loc, a_port), _port_uid(z_loc, z_port))
        if key in circuits:
            raise ValueError(f"{source_sheet} row {row_number} duplicates a switch-port pair")

        a_fdp, z_fdp = value("A-FDP").lower(), value("Z-FDP").lower()
        cable_type = value("CABLE")
        if not a_fdp and not z_fdp and cable_type == "MPO12-SMF":
            circuits[key] = None
            continue
        if not (a_fdp and z_fdp and cable_type == "LC UPC Duplex SMF(OS2)" and value("A-OPTIC") and value("Z-OPTIC")):
            raise ValueError(f"{source_sheet} row {row_number} has an incomplete FDP design")
        circuits[key] = {
            "source_sheet": source_sheet,
            "source_row": row_number,
            "a_port_uid": key[0],
            "z_port_uid": key[1],
            "a_fdp_port": a_fdp,
            "z_fdp_port": z_fdp,
            "a_fdp_rack_uid": _fdp_rack_uid(a_fdp),
            "z_fdp_rack_uid": _fdp_rack_uid(z_fdp),
            "cable_type": cable_type,
            "a_optic": value("A-OPTIC"),
            "z_optic": value("Z-OPTIC"),
        }
        fdp_count += 1

    if len(circuits) != CIRCUITS_PER_TAB or fdp_count != FDP_CIRCUITS_PER_TAB:
        raise ValueError(f"{source_sheet} has {len(circuits)} circuits and {fdp_count} FDP designs")
    return circuits


def _read_design(path: Path) -> list[dict[tuple[str, str], dict | None]]:
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        return [
            _sheet_design(workbook[f"SP{sp} TIER-1 TO TIER-2"], f"SP{sp}: TIER-1 TO TIER-2")
            for sp in (1, 2)
        ]
    finally:
        workbook.close()


def _match_circuits(session, circuits: dict[tuple[str, str], dict | None], *, installed: bool) -> dict[tuple[str, str], str]:
    a_ports, z_ports = zip(*circuits)
    matches = {}
    archive_match = """OR (c.import_status = 'replaced' AND EXISTS (
        SELECT 1 FROM fdp_circuit_designs d WHERE d.source_import_uid = :source_uid AND d.cable_uid = c.uid
    ))""" if installed else ""
    rows = session.execute(text(f"""
        SELECT c.uid, c.a_port_uid, c.z_port_uid
        FROM unnest(CAST(:a AS text[]), CAST(:z AS text[])) AS endpoints(a, z)
        JOIN cables c ON c.a_port_uid = endpoints.a AND c.z_port_uid = endpoints.z
        WHERE c.project_uid = :project AND (c.deleted_at IS NULL {archive_match})
    """), {"a": list(a_ports), "z": list(z_ports), "project": PROJECT, "source_uid": SOURCE_UID})
    for uid, a_port, z_port in rows:
        key = a_port, z_port
        if key in matches:
            raise ValueError(f"Multiple cables match {key}")
        matches[key] = uid
    if missing := circuits.keys() - matches.keys():
        raise ValueError(f"{len(missing)} switch-port pairs lack a source match, including {min(missing)}")
    return matches


def _rack_layout(session) -> dict:
    rack_ids = [uid for pod in RACKS_BY_POD.values() for uid in pod]
    racks = session.scalars(select(db.Cabinet).where(
        db.Cabinet.project_uid == PROJECT,
        db.Cabinet.uid.in_(rack_ids),
        db.Cabinet.category == "FDP",
        db.Cabinet.deleted_at.is_(None),
    ))
    locations = {rack.uid: {
        "cabinet_uid": rack.uid,
        "source_row": rack.source_row,
        "source_col": rack.source_col,
        "rack_tag": rack.layout.get("rack_tag"),
        "position_basis": rack.layout.get("fdp_position_basis"),
        **({"nearest_rack_id": rack.layout["fdp_nearest_rack_id"],
            "nearest_rack_basis": rack.layout["fdp_nearest_rack_basis"]} if rack.layout.get("fdp_nearest_rack_id") else {}),
    } for rack in racks}
    if len(locations) != len(rack_ids) or any(None in position.values() for position in locations.values()):
        raise ValueError("The expected FDP racks could not all be located in the existing OVERHEAD inventory")
    return {
        "position_accuracy": "approximate",
        "rack_size_verified": False,
        "rack_faces": ["B", "W"],
        "pods": {pod: [locations[uid] for uid in ids] for pod, ids in RACKS_BY_POD.items()},
    }


def _design_hash(records) -> str:
    return hashlib.sha256(json.dumps(records, sort_keys=True).encode()).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cutsheet-path", required=True, type=Path)
    parser.add_argument("--source-url", required=True)
    parser.add_argument("--apply", action="store_true", help="Commit the validated design. Default is read-only.")
    args = parser.parse_args()
    sheets = _read_design(args.cutsheet_path)

    with session_factory()() as session, session.begin():
        if args.apply:
            session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:uid))"), {"uid": SOURCE_UID})
        else:
            session.execute(text("SET TRANSACTION READ ONLY"))
        existing = session.get(db.SourceImport, SOURCE_UID)
        installed = existing is not None and existing.summary.get("status") == "installed"
        layouts = _rack_layout(session)
        records = []
        for circuits in sheets:
            matches = _match_circuits(session, circuits, installed=installed)
            records.extend(
                {**row, "source_import_uid": SOURCE_UID, "cable_uid": matches[key]}
                for key, row in circuits.items() if row is not None
            )
        for field in ("cable_uid", "a_fdp_port", "z_fdp_port"):
            if len({row[field] for row in records}) != len(records):
                raise ValueError(f"The design repeats a {field} across tabs")
        summary = {
            "status": "installed" if installed else "planned",
            "matched_circuits": sum(map(len, sheets)),
            "fdp_circuits": len(records),
            "lc_cables_per_trunk": [42, 43],
            "trunk_membership_verified": False,
            "rack_layout": layouts,
            "design_sha256": _design_hash(records),
        }
        if existing and (existing.source_path != args.source_url or any(existing.summary.get(key) != value for key, value in summary.items())):
            raise ValueError("A different FDP design already uses this source revision ID")
        if args.apply and existing is None:
            session.add(db.SourceImport(
                uid=SOURCE_UID, project_uid=PROJECT, source_type="fdp_circuit_design",
                source_path=args.source_url, version_name=SOURCE_VERSION,
                version_date=date(2026, 10, 21), summary=summary,
            ))
            session.flush()
            session.execute(insert(db.FdpCircuitDesign), records)
        if args.apply:
            actual = session.execute(text("SELECT count(*) FROM fdp_circuit_designs WHERE source_import_uid = :uid"), {"uid": SOURCE_UID}).scalar_one()
            if actual != len(records):
                raise ValueError(f"Expected {len(records)} persisted FDP designs, found {actual}")

    print(json.dumps({"source_import_uid": SOURCE_UID, "applied": args.apply, **summary}, indent=2))


if __name__ == "__main__":
    main()
