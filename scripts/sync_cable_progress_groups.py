"""Refresh the reusable LBB01 tracker work groups from the dashboard's classification."""

import argparse
import json
import sys
from pathlib import Path

from sqlalchemy import text

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.api.cable_progress import CLASSIFIED
from backend.persistence.postgresql.session import session_factory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Update the shared Entity Groups catalog.")
    apply = parser.parse_args().apply
    params = {"project": "LBB01"}
    with session_factory()() as session, session.begin():
        session.execute(text("SET LOCAL max_parallel_workers_per_gather = 0"))
        session.execute(text("SET LOCAL work_mem = '32MB'"))
        if apply:
            session.execute(text("SELECT pg_advisory_xact_lock(hashtext('LBB01 cable progress groups'))"))
        session.execute(text("CREATE TEMP TABLE progress_members ON COMMIT DROP AS " + CLASSIFIED + """
            SELECT uid, network, connection, switch_uid, peer_uid,
                   concat_ws(':', :project, 'CABLE-PROGRESS', network, connection) AS group_uid
            FROM classified
        """), params)
        rows = session.execute(text("""
            SELECT network, connection, group_uid, count(*) AS total,
                   array_agg(DISTINCT cabinet_uid ORDER BY cabinet_uid) AS cabinets
            FROM progress_members CROSS JOIN LATERAL (VALUES (switch_uid), (peer_uid)) AS rack(cabinet_uid)
            GROUP BY network, connection, group_uid ORDER BY network, connection
        """)).mappings().all()
        # Every cable contributes two endpoints, including cables within one rack.
        expected = session.execute(text("""
            SELECT count(*) FROM cables WHERE project_uid = :project AND deleted_at IS NULL
        """), params).scalar_one()
        if sum(row.total for row in rows) != expected * 2 or not expected:
            raise ValueError("Tracker groups do not reconcile to the live cable inventory")
        if apply:
            session.execute(text("CREATE INDEX ON progress_members (group_uid, uid)"))
            for row in rows:
                label = {"front_end": "Front end", "back_end": "Back end / RoCE"}[row.network]
                connection = "Other connections" if row.connection == "other" else " to ".join(
                    "nodes" if end == "node" else end.upper() for end in row.connection.split("-")
                )
                result = session.execute(text("""
                    INSERT INTO entity_groups (uid, project_uid, entity_type, name, description, metadata_json)
                    VALUES (:uid, :project, 'cable', :name, :description, CAST(:metadata AS jsonb))
                    ON CONFLICT (uid) DO UPDATE SET metadata_json = entity_groups.metadata_json || excluded.metadata_json,
                        deleted_at = NULL, updated_at = now()
                    WHERE entity_groups.project_uid = :project AND entity_groups.entity_type = 'cable'
                        AND entity_groups.metadata_json ? 'tracker_work_group'
                """), {**params, "uid": row.group_uid, "name": f"Cable Progress · {label} · {connection}",
                        "description": "Shared LBB01 cable work group generated from the tracker dashboard.",
                        "metadata": json.dumps({"tracker_work_group": {"network": row.network,
                            "connection": row.connection, "member_count": row.total // 2, "cabinet_uids": row.cabinets}})})
                if result.rowcount != 1:
                    raise ValueError(f"Unrelated entity group already uses {row.group_uid}")
            session.execute(text("""
                DELETE FROM entity_group_members m USING entity_groups g
                WHERE m.group_uid = g.uid AND g.project_uid = :project AND g.metadata_json ? 'tracker_work_group'
                  AND starts_with(g.uid, concat_ws(':', :project, 'CABLE-PROGRESS', ''))
                  AND NOT EXISTS (SELECT 1 FROM progress_members p WHERE p.group_uid = m.group_uid AND p.uid = m.entity_uid)
            """), params)
            session.execute(text("""
                UPDATE entity_groups g SET deleted_at = now(), updated_at = now()
                WHERE g.project_uid = :project AND g.deleted_at IS NULL AND g.metadata_json ? 'tracker_work_group'
                  AND starts_with(g.uid, concat_ws(':', :project, 'CABLE-PROGRESS', ''))
                  AND NOT EXISTS (SELECT 1 FROM progress_members p WHERE p.group_uid = g.uid)
            """), params)
            session.execute(text("""
                INSERT INTO entity_group_members (group_uid, entity_type, entity_uid, sequence)
                SELECT group_uid, 'cable', uid, row_number() OVER (PARTITION BY group_uid ORDER BY uid)
                FROM progress_members ON CONFLICT DO NOTHING
            """))
            actual = session.execute(text("""
                SELECT count(*) FROM entity_group_members m JOIN entity_groups g ON g.uid = m.group_uid
                WHERE g.project_uid = :project AND g.metadata_json ? 'tracker_work_group'
                  AND starts_with(g.uid, concat_ws(':', :project, 'CABLE-PROGRESS', ''))
            """), params).scalar_one()
            if actual != expected:
                raise ValueError(f"Expected {expected} group members, found {actual}")
    print(f"{'Synced' if apply else 'Previewed'} {len(rows)} groups and {expected:,} cable memberships.")


if __name__ == "__main__":
    main()
