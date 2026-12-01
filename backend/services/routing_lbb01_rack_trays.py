"""Field-confirmed Tier 1 tray links above aligned LBB01 DH1-3 rack columns."""

RACK_TRAY_PAIRS = (
    (1181, 1180), (390, 371), (1201, 1200), (410, 391), (1221, 1220),
    (430, 411), (1241, 1240), (450, 431), (1261, 1260), (470, 451),
)


def resolve_rack_trays(data):
    layout = data['layout']
    if layout['physical_hall_code'] != 'DH1' or layout['room_uid'] not in ('LBB01:A:DH1', 'LBB01:A:DH1-1'):
        return []
    from backend.services.routing_planning import cabinet_review_attachments

    cabinets = {int(c['cabinet_id']): c for c in data['cabinets']
                if c['data_hall_id'] == 'DH1-3' and c['cabinet_id'].isdigit()}
    wanted = {cabinets[number]['cabinet_uid'] for pair in RACK_TRAY_PAIRS for number in pair if number in cabinets}
    takeoffs = cabinet_review_attachments(data, wanted)
    trays = []
    for start, end in RACK_TRAY_PAIRS:
        if start not in cabinets or end not in cabinets:
            continue
        a, b = cabinets[start], cabinets[end]
        source, target = takeoffs.get(a['cabinet_uid']), takeoffs.get(b['cabinet_uid'])
        if not source or not target or a['source_col'] != b['source_col']:
            continue
        x1, y1, _ = source['point']
        x2, y2, _ = target['point']
        if y1 != y2 or x1 == x2:
            continue
        trays.append(dict(
            uid=f'rack-tray:{start}:{end}', label=f'Rack {start}–{end} tray', tier=1,
            elevation_in=layout.get('bottom_basket_elevation_in'), width_in=None,
            planar_length_in=abs(x1 - x2),
            source=dict(cabinet_uid=a['cabinet_uid'], cabinet_id=str(start), cross_route_uid=source['cross_route_uid'], x_in=x1, y_in=y1),
            target=dict(cabinet_uid=b['cabinet_uid'], cabinet_id=str(end), cross_route_uid=target['cross_route_uid'], x_in=x2, y_in=y2),
        ))
    return trays
