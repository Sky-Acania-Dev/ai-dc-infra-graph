"""Apply the field-confirmed LBB01 10.21 FDP cutover to the live cable inventory."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone

from sqlalchemy import select, text

from scripts.import_lbb01_fdp_design import FDP_CIRCUITS_PER_TAB, PROJECT, RACKS_BY_POD, SOURCE_UID, _design_hash
from backend.core.progress_config import default_cable_progress_phase
from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.session import session_factory


LEG_ROWS = """
WITH legs AS (
    SELECT d.cable_uid AS original_uid, d.a_port_uid AS original_a, d.z_port_uid AS original_z,
           d.cable_type, member.*,
           concat_ws(':', d.cable_uid, 'FDP-' || member.side) AS uid,
           member.rack_uid || ':0:' || member.fdp_label AS fdp_uid
    FROM fdp_circuit_designs d
    CROSS JOIN LATERAL (VALUES
        ('A', d.a_port_uid, d.a_fdp_rack_uid, d.a_fdp_port, d.a_optic, d.z_fdp_port, d.z_port_uid),
        ('Z', d.z_port_uid, d.z_fdp_rack_uid, d.z_fdp_port, d.z_optic, d.a_fdp_port, d.a_port_uid)
    ) AS member(side, switch_uid, rack_uid, fdp_label, optic, peer_fdp_label, peer_switch_uid)
    WHERE d.source_import_uid = :source_uid
)
"""


def _inventory_counts(run):
    return dict(run("""
        SELECT count(*) AS legs,
               count(DISTINCT l.switch_uid) AS switch_ports,
               count(DISTINCT l.fdp_uid) AS fdp_ports,
               count(DISTINCT l.rack_uid) AS fdp_racks,
               count(*) FILTER (WHERE old.project_uid = :project AND old.cable_type = 'MPO12-SMF'
                    AND old.a_port_uid = l.original_a AND old.z_port_uid = l.original_z
                    AND old.deleted_at IS NULL AND old.import_status = ''
                    AND (old.current_phase IS NULL OR old.current_phase = 'null'::jsonb)
                    AND old.progress = '{}'::jsonb AND old.length_used_meters = 0 AND old.note = '') AS direct_mpo_legs,
               count(*) FILTER (WHERE old.deleted_at IS NOT NULL AND old.import_status = 'replaced') AS archived_legs,
               count(*) FILTER (WHERE sw.project_uid = :project AND sw.deleted_at IS NULL
                    AND sw.connector_type = 'MPO' AND sw.device_uid IS NOT NULL
                    AND rack.project_uid = :project AND rack.deleted_at IS NULL AND rack.category = 'FDP'
                    AND rack.layout->>'rack_tag' = 'FDP-' || upper(split_part(l.fdp_label, '-', 3))
                        || left(split_part(l.fdp_label, '-', 4), 1)) AS validated_endpoints,
               count(*) FILTER (WHERE active.uid IS NOT NULL OR panel.uid IS NOT NULL) AS existing_records,
               count(*) FILTER (WHERE active.deleted_at IS NULL AND active.project_uid = :project
                    AND active.cable_type = l.cable_type AND panel.deleted_at IS NULL
                    AND panel.cabinet_uid = l.rack_uid AND panel.connector_type = 'LC' AND sw.connector_type = 'LC'
                    AND active.a_port_uid = CASE WHEN l.side = 'A' THEN l.switch_uid ELSE l.fdp_uid END
                    AND active.z_port_uid = CASE WHEN l.side = 'A' THEN l.fdp_uid ELSE l.switch_uid END) AS live_legs
        FROM legs l
        LEFT JOIN cables old ON old.uid = l.original_uid
        LEFT JOIN cables active ON active.uid = l.uid
        LEFT JOIN ports sw ON sw.uid = l.switch_uid
        LEFT JOIN ports panel ON panel.uid = l.fdp_uid
        LEFT JOIN cabinets rack ON rack.uid = l.rack_uid
    """).mappings().one())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Commit the validated cutover. Default is read-only.")
    args = parser.parse_args()
    phase = default_cable_progress_phase("dress_termination")
    phase.task_values["a_side"].value = "terminated"
    phase.task_values["z_side"].value = "terminated"
    params = {"source_uid": SOURCE_UID, "project": PROJECT, "phase": phase.model_dump_json()}
    expected = 4 * FDP_CIRCUITS_PER_TAB

    with session_factory()() as session, session.begin():
        if args.apply:
            session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:source_uid))"), params)
        else:
            session.execute(text("SET TRANSACTION READ ONLY"))
        source = session.get(db.SourceImport, SOURCE_UID)
        if source is None or source.project_uid != PROJECT or source.source_type != "fdp_circuit_design":
            raise ValueError("The LBB01 10.21 FDP revision was not found")
        table = db.FdpCircuitDesign.__table__
        records = [dict(row) for row in session.execute(select(table).where(
            table.c.source_import_uid == SOURCE_UID,
        ).order_by(table.c.source_sheet, table.c.source_row)).mappings()]
        if len(records) * 2 != expected or _design_hash(records) != source.summary.get("design_sha256"):
            raise ValueError("The saved design does not match the reviewed 10.21 circuit data")

        def run(sql):
            return session.execute(text(LEG_ROWS + sql), params)

        installed = source.summary.get("status") == "installed"
        if not installed:
            if source.summary.get("status") != "planned":
                raise ValueError("The FDP revision is not ready for activation")
            if args.apply:
                session.execute(text("LOCK TABLE cabinets, ports, cables IN SHARE ROW EXCLUSIVE MODE"))
            counts = _inventory_counts(run)
            expected_counts = dict.fromkeys(("legs", "switch_ports", "fdp_ports", "direct_mpo_legs", "validated_endpoints"), expected)
            expected_counts.update(existing_records=0, fdp_racks=sum(map(len, RACKS_BY_POD.values())))
            if any(counts[field] != value for field, value in expected_counts.items()):
                raise ValueError(f"Unexpected source circuit, port, or cable state: {counts}")
            if run("""
                SELECT EXISTS (SELECT 1 FROM legs l JOIN cables c ON c.deleted_at IS NULL
                    AND (c.a_port_uid = l.switch_uid OR c.z_port_uid = l.switch_uid)
                    AND c.uid <> l.original_uid)
            """).scalar_one():
                raise ValueError("A switch port is occupied by another live cable")
            if args.apply:
                run("""
                    INSERT INTO ports (uid, project_uid, building_uid, room_uid, cabinet_uid, port_name, connector_type, position)
                    SELECT l.fdp_uid, rack.project_uid, rack.building_uid, rack.room_uid, rack.uid, l.fdp_label, 'LC',
                           jsonb_build_object('fdp_face', upper(right(split_part(l.fdp_label, '-', 4), 1)))
                    FROM legs l JOIN cabinets rack ON rack.uid = l.rack_uid
                """)
                run("""
                    UPDATE ports p SET connector_type = 'LC', updated_at = now()
                    FROM legs l WHERE p.uid = l.switch_uid
                """)
                run("""
                    UPDATE cables SET deleted_at = now(), updated_at = now(), import_status = 'replaced'
                    WHERE uid IN (SELECT original_uid FROM legs)
                """)
                run("""
                    INSERT INTO cables (uid, project_uid, building_uid, room_uid, a_port_uid, z_port_uid,
                        cable_type, cable_group, import_status, construction_phase, current_phase, a_optic, z_optic, note)
                    SELECT l.uid, old.project_uid, old.building_uid, sw.room_uid,
                           CASE WHEN l.side = 'A' THEN l.switch_uid ELSE l.fdp_uid END,
                           CASE WHEN l.side = 'A' THEN l.fdp_uid ELSE l.switch_uid END,
                           l.cable_type, old.cable_group, 'Cable Is Ran: Complete', old.construction_phase, CAST(:phase AS jsonb),
                           CASE WHEN l.side = 'A' THEN jsonb_build_object('model', l.optic, 'side', 'A') END,
                           CASE WHEN l.side = 'Z' THEN jsonb_build_object('model', l.optic, 'side', 'Z') END,
                           'Circuit ' || l.original_uid || ' · Peer FDP ' || l.peer_fdp_label || ' · Peer switch ' || l.peer_switch_uid
                    FROM legs l JOIN cables old ON old.uid = l.original_uid JOIN ports sw ON sw.uid = l.switch_uid
                """)
                run("""
                    UPDATE cabinets SET lifecycle_status = 'installed', updated_at = now()
                    WHERE lifecycle_status = 'not_installed' AND uid IN (SELECT rack_uid FROM legs)
                """)
                source.summary = {**source.summary, "status": "installed", "installed_legs": expected,
                                  "activated_at": datetime.now(timezone.utc).isoformat()}
        if installed or args.apply:
            counts = _inventory_counts(run)
            if counts["live_legs"] != expected or counts["archived_legs"] != expected:
                raise ValueError(f"The installed topology does not reconcile with the FDP revision: {counts}")

    print(json.dumps({"applied": args.apply and not installed, "already_installed": installed,
                      "logical_circuits": len(records), "live_lc_legs": counts["live_legs"],
                      "lc_legs_in_design": expected, "fdp_racks": counts["fdp_racks"]}, indent=2))


if __name__ == "__main__":
    main()
