"""Set nearest rack positions for the installed LBB01 FDPs without changing their inventory IDs."""

import argparse
import json

from sqlalchemy import exists, or_, select, text

from backend.persistence.postgresql import models as db
from backend.persistence.postgresql.routing_models import RoutingCabinetAttachment, RoutingManualCableRoute
from backend.persistence.postgresql.session import session_factory
from scripts.import_lbb01_fdp_design import PROJECT, RACKS_BY_POD, SOURCE_UID


def corrected_positions(include_inferred):
    positions = {'C': (226, 224, 222)}
    if include_inferred:
        for pod, uids in RACKS_BY_POD.items():
            if pod == 'C':
                continue
            ids = [int(uid.rsplit(':', 1)[1]) for uid in uids]
            outward = 1 if ids[-1] > ids[0] else -1
            positions[pod] = tuple(number + (2 - i) * outward for i, number in enumerate(ids))
    return positions


def correct_positions(session, include_inferred):
    positions = corrected_positions(include_inferred)
    source = session.get(db.SourceImport, SOURCE_UID)
    if source is None or source.project_uid != PROJECT or source.summary.get('status') != 'installed':
        raise ValueError('The installed LBB01 10.21 FDP design was not found.')
    nearest = {}
    for pod, ids in positions.items():
        for index, (uid, number) in enumerate(zip(RACKS_BY_POD[pod], ids), 1):
            nearest[uid] = (f'FDP-{pod}{index}', str(number), 'provided' if pod == 'C' else 'inferred')
    anchor_uids = {uid: f"{uid.rsplit(':', 1)[0]}:{number}" for uid, (_, number, _) in nearest.items()}
    cabinets = {rack.uid: rack for rack in session.scalars(select(db.Cabinet).where(
        db.Cabinet.project_uid == PROJECT, db.Cabinet.building_uid == 'LBB01:A', db.Cabinet.deleted_at.is_(None),
        db.Cabinet.uid.in_(set(nearest) | set(anchor_uids.values())),
    ).order_by(db.Cabinet.uid).with_for_update())}
    if cabinets.keys() != set(nearest) | set(anchor_uids.values()):
        raise ValueError('An FDP or one of its nearest rack positions was not found.')
    for uid, (tag, _, _) in nearest.items():
        rack, anchor = cabinets[uid], cabinets[anchor_uids[uid]]
        if rack.category != 'FDP' or rack.layout.get('rack_tag') != tag or rack.source_row is None or rack.source_col is None:
            raise ValueError(f'{tag} does not match the installed rack record.')
        if anchor.room_uid != rack.room_uid or anchor.source_row != rack.source_row or anchor.source_col is None:
            raise ValueError(f'{tag} nearest rack position must be in the same row.')
        if anchor is not rack and (anchor.category != 'N/A' or anchor.lifecycle_status != 'not_planned'):
            raise ValueError(f'{tag} nearest rack position is occupied by another cabinet.')
    moving = [uid for uid, (_, number, _) in nearest.items()
              if (cabinets[uid].layout.get('fdp_nearest_rack_id') or cabinets[uid].cabinet_id) != number]
    covered = [anchor_uids[uid] for uid in moving if anchor_uids[uid] != uid]
    if session.scalar(select(or_(
        exists().where(db.Port.cabinet_uid.in_(covered), db.Port.deleted_at.is_(None)),
        exists().where(db.Device.cabinet_uid.in_(covered), db.Device.deleted_at.is_(None)),
        exists().where(RoutingCabinetAttachment.cabinet_uid.in_(moving + covered)),
        exists().where(or_(RoutingManualCableRoute.source_cabinet_uid.in_(moving + covered),
                           RoutingManualCableRoute.destination_cabinet_uid.in_(moving + covered))),
    ))):
        raise ValueError('An affected rack position has an explicit route, an attachment, or live inventory at the placeholder.')
    rack_layout = source.summary['rack_layout']
    if not set(nearest) <= {entry['cabinet_uid'] for rows in rack_layout['pods'].values() for entry in rows}:
        raise ValueError('The installed design summary does not contain every affected FDP.')
    corrected_pods = {}
    for pod, rows in rack_layout['pods'].items():
        corrected_pods[pod] = []
        for entry in rows:
            uid = entry['cabinet_uid']
            if uid not in nearest:
                corrected_pods[pod].append(entry)
                continue
            _, number, basis = nearest[uid]
            layout = {**cabinets[uid].layout, 'fdp_nearest_rack_id': number, 'fdp_nearest_rack_basis': basis}
            if cabinets[uid].layout != layout:
                cabinets[uid].layout = layout
            corrected_pods[pod].append({**entry, 'nearest_rack_id': number, 'nearest_rack_basis': basis})
    if corrected_pods != rack_layout['pods']:
        source.summary = {**source.summary, 'rack_layout': {**rack_layout, 'pods': corrected_pods}}
    return {tag: {'nearest_rack_id': number, 'basis': basis} for tag, number, basis in nearest.values()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Commit the validated correction. The default rolls back.')
    parser.add_argument('--include-inferred', action='store_true', help='Use C’s spacing pattern as an estimate for the other pods.')
    args = parser.parse_args()
    with session_factory()(autoflush=False) as session, session.begin():
        session.execute(text('SELECT pg_advisory_xact_lock(hashtext(:uid))'), {'uid': SOURCE_UID})
        result = correct_positions(session, args.include_inferred)
        session.flush()
        if not args.apply:
            session.rollback()
    print(json.dumps({'applied': args.apply, 'positions': result}, indent=2))


if __name__ == '__main__':
    main()
