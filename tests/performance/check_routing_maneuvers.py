"""Actual-inventory maneuver audit; every write rolls back in a named test DB."""
from collections import defaultdict
from copy import deepcopy
import json
from pathlib import Path
from time import perf_counter
from unittest.mock import patch
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session,sessionmaker
from backend.main import app
from backend.persistence.postgresql.session import create_postgresql_engine
from backend.services.routing_configuration import find_layout
from backend.services.routing_inventory_review import inventory_review_context
from backend.services.routing_manual_paths import chain_legs,validate_chain,resolve_legs
from tests.performance.check_routing_storage import fingerprint
from tests.unit.test_routing_review_changes import apply_changes


def audit():
    engine=create_postgresql_engine()
    if not (engine.url.database or '').startswith('junction_test_'):
        raise RuntimeError('Use an isolated junction_test_* database only.')
    with engine.connect() as connection:
        outer=connection.begin()
        factory=sessionmaker(bind=connection,autoflush=False,expire_on_commit=False,join_transaction_mode='create_savepoint')
        try:
            with factory() as session:
                before,count=fingerprint(session)
                uid=find_layout(session,'LBB01','A','DH1').uid
                review,planner=inventory_review_context(session,uid)
            pairs=defaultdict(list)
            for g in review['groups']:
                if g['route_source']=='DEFAULT' and g['route']:pairs[(g['source_cabinet_uid'],g['destination_cabinet_uid'])].append(g)
            for pair,groups in pairs.items():
                if len(groups)<3:continue
                path=planner.route(*pair,1,1)
                if not path or not path['load_ids']:continue
                source=planner.endpoint(pair[0],1)
                spur=next((eid for target,eid in planner.adjacency[source] if eid!=path['load_ids'][0]
                           and target!=planner.endpoint(pair[1],1) and planner.edges[eid]['edge_type']=='CROSS_ROUTE'
                           and planner.edges[eid]['planar_length_in']>=2),None)
                if spur:break
            groups=groups[:3];ids=[spur,spur]+path['load_ids']
            stops=[dict(uid='audit-turn',kind='U_TURN',after_edge_index=0,position_in=None,extra_length_in=96),
                   dict(uid='audit-slack',kind='SLACK_STORAGE',after_edge_index=len(ids)-1,extra_length_in=48)]
            payload=dict(scope='hall',topology_revision=review['topology_revision'],response_mode='changes',expected_review_revision=review['review_revision'],
                groups=[dict(group_uid=g['uid'],expected_version=None,segment_ids=ids,start_tier=1,end_tier=1,maneuvers=stops) for g in groups])
            with patch('backend.api.routing.session_factory',return_value=factory),TestClient(app) as client:
                started=perf_counter();response=client.post(f'/routing/layouts/{uid}/manual-routes/batch',json=payload);elapsed=perf_counter()-started
                assert response.status_code==200,response.text[:1000]
                value=response.json();assert len(value['review_patch']['group_updates'])==3
                saved=apply_changes(review,value['review_patch'])
                fresh=client.get(f'/routing/layouts/{uid}/cable-review?scope=hall').json()
                assert {k:v for k,v in fresh.items() if k!='build_ms'}=={k:v for k,v in saved.items() if k!='build_ms'}
                assert client.post(f'/routing/layouts/{uid}/manual-routes/batch',json=payload).status_code==409
            chosen=[g for g in saved['groups'] if g['uid'] in {g['uid'] for g in groups}]
            assert all(g['route']['extra_stored_length_in']==144 and len(g['route']['maneuvers'])==2 for g in chosen)
            assert all(len(load['group_indices'])==len(set(load['group_indices'])) for load in saved['loads'])
            # Simulate harmless subdivision of the incoming/return edge. No graph IDs persist.
            points,_=validate_chain(planner,*pair,ids,True,maneuvers=stops)
            legs=chain_legs(planner,points,ids,stops)
            split=deepcopy(planner);edge=split.edges.pop(spur);a,b=edge['source'],edge['target']
            middle=(a[0],(a[1]+b[1])//2,a[2])
            assert a!=middle!=b
            split.nodes[middle]={**split.nodes[a], 'node_id':'audit-subdivision', 'x_in':middle[0], 'y_in':middle[1], 'cabinet_uid':None}
            for n,(start,end) in enumerate(((a,middle),(middle,b))):
                eid=f'{spur}:split:{n}';split.edges[eid]={**edge,'id':eid,'source':start,'target':end,'planar_length_in':abs(end[1]-start[1])}
            resolved=resolve_legs(split,*pair,legs)
            assert resolved['planar_length_in']==chosen[0]['route']['planar_length_in']
            assert resolved['extra_stored_length_in']==144 and len(resolved['maneuvers'])==2
            Path('tmp/route-maneuvers-fixture.json').write_text(json.dumps(dict(before=review,patch=value['review_patch'],after=fresh)),encoding='utf-8')
            result=dict(groups=len(review['groups']),inventory_cables=review['inventory_cable_count'],changed_groups=len(chosen),
                save_seconds=round(elapsed,3),response_bytes=len(response.content),maneuvers_per_group=2,subdivision_preserved=True,
                unique_segment_memberships=True,full_reload_matches=True,manual_routes_preserved=count)
        finally:outer.rollback()
    with Session(engine) as session:assert fingerprint(session)==(before,count)
    result.update(rolled_back=True,manual_routes_sha256=before)
    Path('tmp/route-maneuvers-audit.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(result,indent=2),flush=True)


if __name__=='__main__':audit()
