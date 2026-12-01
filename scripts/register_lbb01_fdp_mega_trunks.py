"""Register the field-reported, off-cutsheet LBB01 FDP mega trunks."""

import argparse

from sqlalchemy import select, text
from sqlalchemy.orm import aliased

from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.session import session_factory
from backend.services.routing_cables import FDP_MEGA_TRUNK_TYPE
from scripts.import_lbb01_fdp_design import RACKS_BY_POD, SOURCE_UID


POD_PAIRS = (('A', 'E'), ('B', 'G'), ('C', 'F'), ('D', 'H'))


def register_trunks(session):
    design = session.get(db.SourceImport, SOURCE_UID)
    if design is None or design.summary.get('status') != 'installed':
        raise ValueError('The installed LBB01 FDP layout is required.')

    session.execute(text('LOCK TABLE cabinets, ports, cables IN SHARE ROW EXCLUSIVE MODE'))
    rack_uids = [uid for racks in RACKS_BY_POD.values() for uid in racks]
    racks = {rack.uid: rack for rack in session.scalars(select(db.Cabinet).where(
        db.Cabinet.uid.in_(rack_uids), db.Cabinet.project_uid == 'LBB01', db.Cabinet.building_uid == 'LBB01:A',
        db.Cabinet.category == 'FDP', db.Cabinet.deleted_at.is_(None)))}
    for pod, uids in RACKS_BY_POD.items():
        for number, uid in enumerate(uids, 1):
            if uid not in racks or racks[uid].layout.get('rack_tag') != f'FDP-{pod}{number}':
                raise ValueError(f'FDP-{pod}{number} is missing or has changed in the live layout.')

    plans = {}
    for a, z in POD_PAIRS:
        for index, (a_uid, z_uid) in enumerate(zip(RACKS_BY_POD[a], RACKS_BY_POD[z]), 1):
            for number in (1, 2):
                uid = f'LBB01:FDP-MEGA-TRUNK:{a}{index}-{z}{index}:{number}'
                plans[uid] = (racks[a_uid], racks[z_uid], number)

    a_port, z_port = aliased(db.Port), aliased(db.Port)
    live = session.execute(select(db.Cable.uid, a_port.cabinet_uid, z_port.cabinet_uid).select_from(db.Cable)
        .join(a_port, a_port.uid == db.Cable.a_port_uid).join(z_port, z_port.uid == db.Cable.z_port_uid)
        .where(db.Cable.project_uid == 'LBB01', db.Cable.deleted_at.is_(None),
            a_port.cabinet_uid.in_(rack_uids), z_port.cabinet_uid.in_(rack_uids)))
    pairs = {frozenset((a.uid, z.uid)) for a, z, _ in plans.values()}
    for uid, a, z in live:
        if uid not in plans and frozenset((a, z)) in pairs:
            raise ValueError(f'The FDP pair {a} / {z} already has a separately recorded cable. Reconcile it first.')

    created = 0
    for uid, (a, z, number) in plans.items():
        a_port_uid, z_port_uid = f'{uid}:A', f'{uid}:Z'
        existing = session.get(db.Cable, uid)
        if existing is not None:
            if (existing.project_uid, existing.cable_type, existing.a_port_uid, existing.z_port_uid, existing.deleted_at) != (
                    'LBB01', FDP_MEGA_TRUNK_TYPE, a_port_uid, z_port_uid, None):
                raise ValueError(f'Existing record conflicts with {uid}.')
            continue
        for port_uid, rack in ((a_port_uid, a), (z_port_uid, z)):
            if session.get(db.Port, port_uid) is not None:
                raise ValueError(f'A logical trunk endpoint already exists for {uid}.')
            session.add(db.Port(uid=port_uid, project_uid=rack.project_uid, building_uid=rack.building_uid,
                room_uid=rack.room_uid, cabinet_uid=rack.uid, port_name=f'Mega trunk {number}', connector_type='other',
                position={'endpoint_kind': 'FDP_MEGA_TRUNK'}, note='Logical rack endpoint. Physical connector and port are unspecified.'))
        session.flush()
        session.add(db.Cable(uid=uid, project_uid=a.project_uid, building_uid=a.building_uid, room_uid=a.room_uid,
            a_port_uid=a_port_uid, z_port_uid=z_port_uid, cable_type=FDP_MEGA_TRUNK_TYPE, construction_phase='RoCE',
            note='Field-reported FDP-to-FDP cable outside the cutsheet. Display number is local to this FDP pair.'))
        created += 1
    session.flush()
    return {'pairs': len(pairs), 'cables': len(plans), 'created': created}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Commit the checked registration. The default rolls back.')
    args = parser.parse_args()
    with session_factory()(autoflush=False) as session, session.begin():
        result = register_trunks(session)
        if not args.apply:
            session.rollback()
    print('Registered' if args.apply else 'Preview (rolled back)', result)


if __name__ == '__main__':
    main()
