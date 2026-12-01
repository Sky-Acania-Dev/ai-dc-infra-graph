"""Crew self-claiming and production review inbox; preserve original V1 records."""
from alembic import op
import sqlalchemy as sa

revision = 'b42a91d6e8f0'
down_revision = 'a31f87c902de'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('tasks', sa.Column('claim_mode', sa.Text(), nullable=False, server_default='individual'))
    op.add_column('tasks', sa.Column('claimed_by_personnel_uid', sa.Text(), sa.ForeignKey('personnel.uid')))
    op.add_column('tasks', sa.Column('shift_uid', sa.Text(), sa.ForeignKey('work_shifts.uid')))
    op.execute('UPDATE tasks SET claimed_by_personnel_uid=assigned_personnel_uid WHERE is_flexible AND claimed_at IS NOT NULL')
    op.drop_constraint('ck_flexible_single_worker', 'tasks', type_='check')
    op.create_check_constraint('ck_tasks_claim_mode', 'tasks', "claim_mode in ('individual','crew','either')")
    op.create_check_constraint('ck_flexible_exclusive_subject', 'tasks', "NOT is_flexible OR (NOT (assigned_crew_uid IS NOT NULL AND assigned_personnel_uid IS NOT NULL) AND (assigned_crew_uid IS NULL OR claim_mode <> 'individual') AND (assigned_personnel_uid IS NULL OR claim_mode <> 'crew'))")
    op.add_column('production_reviews', sa.Column('decision', sa.Text(), nullable=False, server_default='accept'))
    op.add_column('production_reviews', sa.Column('adjusted_reported_quantity', sa.Numeric(16, 3)))
    op.add_column('production_reviews', sa.Column('adjusted_labor_hours', sa.Numeric(16, 3)))
    op.create_check_constraint('ck_production_review_decision', 'production_reviews', "decision in ('accept','modify','deny')")
    op.create_check_constraint('ck_production_review_values', 'production_reviews', 'accepted_quantity >= 0 AND (adjusted_reported_quantity IS NULL OR adjusted_reported_quantity >= 0) AND (adjusted_labor_hours IS NULL OR adjusted_labor_hours > 0)')
    op.create_table('workforce_notifications',
        sa.Column('uid', sa.Text(), primary_key=True),
        sa.Column('project_uid', sa.Text(), sa.ForeignKey('projects.uid'), nullable=False),
        sa.Column('recipient_user_uid', sa.Text(), sa.ForeignKey('users.uid'), nullable=False),
        sa.Column('actor_user_uid', sa.Text(), sa.ForeignKey('users.uid'), nullable=False),
        sa.Column('production_uid', sa.Text(), sa.ForeignKey('crew_production.uid'), nullable=False),
        sa.Column('title', sa.Text(), nullable=False), sa.Column('message', sa.Text(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('read_at', sa.DateTime(timezone=True)))
    op.create_index('ix_workforce_notifications_inbox', 'workforce_notifications', ['recipient_user_uid', 'project_uid', 'created_at'])


def downgrade():
    op.execute("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM tasks WHERE claim_mode<>'individual' OR shift_uid IS NOT NULL)
        OR EXISTS(SELECT 1 FROM production_reviews WHERE decision<>'accept' OR adjusted_reported_quantity IS NOT NULL OR adjusted_labor_hours IS NOT NULL)
        OR EXISTS(SELECT 1 FROM workforce_notifications) THEN RAISE EXCEPTION 'Export workforce claim/review data before downgrading'; END IF; END $$""")
    op.drop_table('workforce_notifications')
    op.drop_constraint('ck_production_review_values', 'production_reviews', type_='check')
    op.drop_constraint('ck_production_review_decision', 'production_reviews', type_='check')
    for name in ('adjusted_labor_hours', 'adjusted_reported_quantity', 'decision'):
        op.drop_column('production_reviews', name)
    op.drop_constraint('ck_flexible_exclusive_subject', 'tasks', type_='check')
    op.drop_constraint('ck_tasks_claim_mode', 'tasks', type_='check')
    op.create_check_constraint('ck_flexible_single_worker', 'tasks', 'NOT is_flexible OR assigned_crew_uid IS NULL')
    for name in ('shift_uid', 'claimed_by_personnel_uid', 'claim_mode'):
        op.drop_column('tasks', name)
