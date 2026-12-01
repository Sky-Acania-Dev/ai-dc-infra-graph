"""HR and crew management V1, additive history and existing task dispatch.

Revision ID: a31f87c902de
Revises: 3a7c0d9e5f21
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "a31f87c902de"
down_revision = "3a7c0d9e5f21"
branch_labels = None
depends_on = None

LEGACY_TASK_TYPES = ('cable_pull', 'cable_dress', 'cable_termination', 'cable_test', 'cable_label', 'cable_rework', 'cable_retirement', 'cable_removal', 'inspection')
EVENT_TYPES = ('created', 'assigned', 'started', 'submitted', 'approved', 'denied', 'cancelled', 'abandoned', 'superseded', 'applied')


def upgrade():
    for ddl in TABLE_DDL + INDEX_DDL:
        op.execute(ddl)
    op.add_column('personnel', sa.Column('employee_uuid', postgresql.UUID(as_uuid=True)))
    # Deterministic UUID backfill preserves every legacy primary/foreign key.
    op.execute("UPDATE personnel SET employee_uuid = md5('personnel:' || uid)::uuid")
    op.alter_column('personnel', 'employee_uuid', nullable=False, server_default=sa.text('gen_random_uuid()'))
    op.create_unique_constraint('uq_personnel_employee_uuid', 'personnel', ['employee_uuid'])
    for name, kind, default in [
        ('employment_status', sa.Text(), 'active'), ('skills', postgresql.JSONB(), '[]'),
        ('qualifications', postgresql.JSONB(), '[]'), ('dossier', postgresql.JSONB(), '{}'),
        ('operational_role', sa.Text(), 'worker'), ('can_dispatch', sa.Boolean(), 'false'),
    ]:
        op.add_column('personnel', sa.Column(name, kind, nullable=False, server_default=default))
    op.execute("UPDATE personnel SET employment_status = 'inactive' WHERE NOT active")
    op.create_check_constraint('ck_personnel_employment_status', 'personnel', "employment_status in ('active','leave','inactive','terminated')")
    op.create_check_constraint('ck_personnel_operational_role', 'personnel', "operational_role in ('worker','lead','general_foreman','site_manager')")
    op.execute("""CREATE FUNCTION workforce_immutable_employee_uuid() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.employee_uuid IS DISTINCT FROM OLD.employee_uuid THEN RAISE EXCEPTION 'Employee UUID is permanent'; END IF; RETURN NEW; END $$""")
    op.execute('CREATE TRIGGER workforce_employee_uuid BEFORE UPDATE OF employee_uuid ON personnel FOR EACH ROW EXECUTE FUNCTION workforce_immutable_employee_uuid()')
    op.execute("INSERT INTO employment_history(uid, personnel_uid, effective_at, snapshot) SELECT md5('employment:' || uid), uid, created_at, jsonb_build_object('project_uid', project_uid, 'employment_status', employment_status, 'company', company, 'trade', trade, 'source', 'legacy_baseline') FROM personnel")
    op.drop_constraint('ck_crew_members_role', 'crew_members', type_='check')
    op.create_check_constraint('ck_crew_members_role', 'crew_members', "role_in_crew in ('lead', 'assistant_lead', 'member', 'foreman')")
    # Keep historical roles even if a legacy crew had multiple leads.
    op.execute("INSERT INTO crew_membership_history(uid,crew_uid,personnel_uid,role_in_crew,effective_at,ended_at) SELECT md5(crew_uid || ':' || personnel_uid),crew_uid,personnel_uid,role_in_crew,created_at,CASE WHEN active THEN NULL ELSE now() END FROM crew_members")
    op.execute("""WITH ranked AS (SELECT crew_uid,personnel_uid,row_number() OVER (PARTITION BY crew_uid ORDER BY created_at,personnel_uid) AS n FROM crew_members WHERE active AND role_in_crew='lead')
        UPDATE crew_members m SET role_in_crew='assistant_lead' FROM ranked r WHERE m.crew_uid=r.crew_uid AND m.personnel_uid=r.personnel_uid AND r.n>1""")
    op.execute("""UPDATE crew_membership_history h SET ended_at=now() FROM crew_members m WHERE h.crew_uid=m.crew_uid AND h.personnel_uid=m.personnel_uid AND h.ended_at IS NULL AND h.role_in_crew<>m.role_in_crew""")
    op.execute("""INSERT INTO crew_membership_history(uid,crew_uid,personnel_uid,role_in_crew) SELECT md5('normalized:'||m.crew_uid||':'||m.personnel_uid),m.crew_uid,m.personnel_uid,m.role_in_crew FROM crew_members m WHERE m.active AND NOT EXISTS(SELECT 1 FROM crew_membership_history h WHERE h.crew_uid=m.crew_uid AND h.personnel_uid=m.personnel_uid AND h.ended_at IS NULL)""")
    op.create_index('uq_crew_one_leader', 'crew_members', ['crew_uid'], unique=True, postgresql_where=sa.text("active AND role_in_crew='lead'"))
    op.drop_constraint('ck_tasks_task_type', 'tasks', type_='check')
    for uid in LEGACY_TASK_TYPES:
        op.execute(f"INSERT INTO task_definitions(uid,name,responsibilities) VALUES ('{uid}', '{uid.replace('_', ' ').title()}', jsonb_build_array('{uid}'))")
    op.create_foreign_key('fk_tasks_definition', 'tasks', 'task_definitions', ['task_type'], ['uid'])
    op.add_column('tasks', sa.Column('is_flexible', sa.Boolean(), nullable=False, server_default='false'))
    for name in ('published_at', 'claimed_at'):
        op.add_column('tasks', sa.Column(name, sa.DateTime(timezone=True)))
    op.add_column('tasks', sa.Column('work_area_uid', sa.Text(), sa.ForeignKey('rooms.uid')))
    op.add_column('tasks', sa.Column('required_skills', postgresql.JSONB(), nullable=False, server_default='[]'))
    op.create_check_constraint('ck_flexible_single_worker', 'tasks', 'NOT is_flexible OR assigned_crew_uid IS NULL')
    op.create_index('ix_tasks_flexible_pool', 'tasks', ['project_uid', 'status', 'published_at'], postgresql_where=sa.text('is_flexible AND deleted_at IS NULL'))
    op.drop_constraint('ck_task_events_type', 'task_events', type_='check')
    op.create_check_constraint('ck_task_events_type', 'task_events', f"event_type in {EVENT_TYPES + ('published', 'claimed', 'released')}")


def downgrade():
    # Refuse a lossy downgrade when V1 data is present. Existing topology is never deleted.
    op.execute("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM tasks WHERE is_flexible OR task_type NOT IN ('cable_pull','cable_dress','cable_termination','cable_test','cable_label','cable_rework','cable_retirement','cable_removal','inspection'))
        OR EXISTS(SELECT 1 FROM crew_production) OR EXISTS(SELECT 1 FROM workforce_attendance)
        OR EXISTS(SELECT 1 FROM workforce_audit) OR EXISTS(SELECT 1 FROM work_shifts)
        OR EXISTS(SELECT 1 FROM crew_deployments) OR EXISTS(SELECT 1 FROM task_definitions WHERE uid NOT IN ('cable_pull','cable_dress','cable_termination','cable_test','cable_label','cable_rework','cable_retirement','cable_removal','inspection'))
        THEN RAISE EXCEPTION 'Export workforce data before downgrading HR V1'; END IF; END $$""")
    op.drop_constraint('ck_task_events_type', 'task_events', type_='check')
    op.create_check_constraint('ck_task_events_type', 'task_events', f'event_type in {EVENT_TYPES}')
    op.drop_index('ix_tasks_flexible_pool', table_name='tasks')
    op.drop_constraint('ck_flexible_single_worker', 'tasks', type_='check')
    for name in ('required_skills', 'work_area_uid', 'claimed_at', 'published_at', 'is_flexible'):
        op.drop_column('tasks', name)
    op.drop_constraint('fk_tasks_definition', 'tasks', type_='foreignkey')
    op.create_check_constraint('ck_tasks_task_type', 'tasks', f'task_type in {LEGACY_TASK_TYPES}')
    op.drop_index('uq_crew_one_leader', table_name='crew_members')
    op.execute("UPDATE crew_members SET role_in_crew='foreman' WHERE role_in_crew='assistant_lead'")
    op.drop_constraint('ck_crew_members_role', 'crew_members', type_='check')
    op.create_check_constraint('ck_crew_members_role', 'crew_members', "role_in_crew in ('lead','member','foreman')")
    op.execute('DROP TRIGGER workforce_employee_uuid ON personnel')
    op.execute('DROP FUNCTION workforce_immutable_employee_uuid()')
    op.drop_constraint('ck_personnel_employment_status', 'personnel', type_='check')
    op.drop_constraint('ck_personnel_operational_role', 'personnel', type_='check')
    for name in ('can_dispatch', 'operational_role', 'dossier', 'qualifications', 'skills', 'employment_status', 'employee_uuid'):
        op.drop_column('personnel', name)
    for name in ('production_reviews','crew_production','workforce_attendance','workforce_audit','crew_deployments','crew_membership_history','employment_history','work_shifts','task_definitions'):
        op.drop_table(name)

# Frozen DDL: deliberately independent of application model changes.
TABLE_DDL = [
    """
CREATE TABLE task_definitions (
	uid TEXT NOT NULL, 
	name TEXT NOT NULL, 
	responsibilities JSONB DEFAULT '[]' NOT NULL, 
	unit TEXT DEFAULT 'items' NOT NULL, 
	required_skills JSONB DEFAULT '[]' NOT NULL, 
	active BOOLEAN DEFAULT 'true' NOT NULL, 
	PRIMARY KEY (uid)
)

""",
    """
CREATE TABLE work_shifts (
	uid TEXT NOT NULL, 
	project_uid TEXT NOT NULL, 
	name TEXT NOT NULL, 
	start_time TEXT NOT NULL, 
	end_time TEXT NOT NULL, 
	timezone TEXT NOT NULL, 
	PRIMARY KEY (uid), 
	CONSTRAINT uq_shift_project_name UNIQUE (project_uid, name), 
	FOREIGN KEY(project_uid) REFERENCES projects (uid)
)

""",
    """
CREATE TABLE workforce_audit (
	uid TEXT NOT NULL, 
	project_uid TEXT NOT NULL, 
	entity_uid TEXT NOT NULL, 
	action TEXT NOT NULL, 
	actor_user_uid TEXT NOT NULL, 
	payload JSONB DEFAULT '{}' NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
	PRIMARY KEY (uid), 
	FOREIGN KEY(project_uid) REFERENCES projects (uid), 
	FOREIGN KEY(actor_user_uid) REFERENCES users (uid)
)

""",
    """
CREATE TABLE crew_membership_history (
	uid TEXT NOT NULL, 
	crew_uid TEXT NOT NULL, 
	personnel_uid TEXT NOT NULL, 
	role_in_crew TEXT NOT NULL, 
	effective_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
	ended_at TIMESTAMP WITH TIME ZONE, 
	recorded_by TEXT, 
	PRIMARY KEY (uid), 
	CONSTRAINT ck_membership_dates CHECK (ended_at IS NULL OR ended_at >= effective_at), 
	FOREIGN KEY(crew_uid) REFERENCES crews (uid), 
	FOREIGN KEY(personnel_uid) REFERENCES personnel (uid), 
	FOREIGN KEY(recorded_by) REFERENCES users (uid)
)

""",
    """
CREATE TABLE employment_history (
	uid TEXT NOT NULL, 
	personnel_uid TEXT NOT NULL, 
	effective_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
	snapshot JSONB DEFAULT '{}' NOT NULL, 
	recorded_by TEXT, 
	PRIMARY KEY (uid), 
	FOREIGN KEY(personnel_uid) REFERENCES personnel (uid), 
	FOREIGN KEY(recorded_by) REFERENCES users (uid)
)

""",
    """
CREATE TABLE crew_deployments (
	uid TEXT NOT NULL, 
	project_uid TEXT NOT NULL, 
	crew_uid TEXT, 
	personnel_uid TEXT, 
	work_area_uid TEXT NOT NULL, 
	shift_uid TEXT, 
	effective_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	ended_at TIMESTAMP WITH TIME ZONE, 
	note TEXT DEFAULT '' NOT NULL, 
	PRIMARY KEY (uid), 
	CONSTRAINT ck_deployment_subject CHECK ((crew_uid IS NOT NULL) <> (personnel_uid IS NOT NULL)), 
	CONSTRAINT ck_deployment_dates CHECK (ended_at IS NULL OR ended_at > effective_at), 
	FOREIGN KEY(project_uid) REFERENCES projects (uid), 
	FOREIGN KEY(crew_uid) REFERENCES crews (uid), 
	FOREIGN KEY(personnel_uid) REFERENCES personnel (uid), 
	FOREIGN KEY(work_area_uid) REFERENCES rooms (uid), 
	FOREIGN KEY(shift_uid) REFERENCES work_shifts (uid)
)

""",
    """
CREATE TABLE crew_production (
	uid TEXT NOT NULL, 
	project_uid TEXT NOT NULL, 
	crew_uid TEXT NOT NULL, 
	task_type TEXT NOT NULL, 
	task_uid TEXT, 
	work_area_uid TEXT NOT NULL, 
	work_date DATE NOT NULL, 
	reported_quantity NUMERIC(16, 3) NOT NULL, 
	labor_hours NUMERIC(16, 3) NOT NULL, 
	unit TEXT NOT NULL, 
	definition_snapshot JSONB DEFAULT '{}' NOT NULL, 
	note TEXT DEFAULT '' NOT NULL, 
	reported_by TEXT NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
	PRIMARY KEY (uid), 
	CONSTRAINT ck_production_values CHECK (reported_quantity >= 0 AND labor_hours > 0), 
	FOREIGN KEY(project_uid) REFERENCES projects (uid), 
	FOREIGN KEY(crew_uid) REFERENCES crews (uid), 
	FOREIGN KEY(task_type) REFERENCES task_definitions (uid), 
	FOREIGN KEY(task_uid) REFERENCES tasks (uid), 
	FOREIGN KEY(work_area_uid) REFERENCES rooms (uid), 
	FOREIGN KEY(reported_by) REFERENCES users (uid)
)

""",
    """
CREATE TABLE workforce_attendance (
	uid TEXT NOT NULL, 
	project_uid TEXT NOT NULL, 
	personnel_uid TEXT NOT NULL, 
	crew_uid TEXT, 
	task_uid TEXT, 
	work_area_uid TEXT NOT NULL, 
	work_date DATE NOT NULL, 
	labor_hours NUMERIC(12, 3) NOT NULL, 
	verified_by TEXT NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
	PRIMARY KEY (uid), 
	CONSTRAINT ck_attendance_hours CHECK (labor_hours > 0 AND labor_hours <= 24), 
	FOREIGN KEY(project_uid) REFERENCES projects (uid), 
	FOREIGN KEY(personnel_uid) REFERENCES personnel (uid), 
	FOREIGN KEY(crew_uid) REFERENCES crews (uid), 
	FOREIGN KEY(task_uid) REFERENCES tasks (uid), 
	FOREIGN KEY(work_area_uid) REFERENCES rooms (uid), 
	FOREIGN KEY(verified_by) REFERENCES users (uid)
)

""",
    """
CREATE TABLE production_reviews (
	uid TEXT NOT NULL, 
	production_uid TEXT NOT NULL, 
	accepted_quantity NUMERIC(16, 3) NOT NULL, 
	note TEXT DEFAULT '' NOT NULL, 
	reviewed_by TEXT NOT NULL, 
	created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL, 
	PRIMARY KEY (uid), 
	FOREIGN KEY(production_uid) REFERENCES crew_production (uid), 
	FOREIGN KEY(reviewed_by) REFERENCES users (uid)
)

""",
]
INDEX_DDL = [
    """CREATE INDEX ix_workforce_audit_project_uid ON workforce_audit (project_uid)""",
    """CREATE INDEX ix_membership_employee_dates ON crew_membership_history (personnel_uid, effective_at)""",
    """CREATE UNIQUE INDEX uq_membership_open ON crew_membership_history (crew_uid, personnel_uid) WHERE ended_at IS NULL""",
    """CREATE INDEX ix_employment_history_personnel_uid ON employment_history (personnel_uid)""",
    """CREATE INDEX ix_deployment_project_dates ON crew_deployments (project_uid, effective_at)""",
    """CREATE INDEX ix_production_project_date ON crew_production (project_uid, work_date)""",
    """CREATE INDEX ix_attendance_employee_date ON workforce_attendance (personnel_uid, work_date)""",
    """CREATE INDEX ix_production_reviews_production_uid ON production_reviews (production_uid)""",
]
