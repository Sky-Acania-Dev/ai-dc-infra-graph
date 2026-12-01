"""Group-specific U-turn/slack storage; preserve all existing manual routes."""
from alembic import op
import sqlalchemy as sa

revision = 'c53b02e7f901'
down_revision = '9e143ad728bc'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('routing_cable_storage',
        sa.Column('uid', sa.Text(), primary_key=True),
        sa.Column('routing_layout_uid', sa.Text(), sa.ForeignKey('routing_layouts.uid', ondelete='CASCADE'), nullable=False),
        sa.Column('source_cabinet_uid', sa.Text(), nullable=False),
        sa.Column('destination_cabinet_uid', sa.Text(), nullable=False),
        sa.Column('cable_type', sa.Text(), nullable=False),
        sa.Column('kind', sa.Text(), nullable=False),
        sa.Column('owner_kind', sa.Text(), nullable=False),
        sa.Column('owner_uid', sa.Text(), nullable=False),
        sa.Column('tier', sa.Integer(), nullable=False),
        sa.Column('start_in', sa.Integer(), nullable=False),
        sa.Column('end_in', sa.Integer(), nullable=False),
        sa.Column('direction', sa.Integer(), nullable=False),
        sa.Column('position_in', sa.Integer()),
        sa.Column('extra_length_in', sa.Integer()),
        sa.Column('notes', sa.Text(), nullable=False, server_default=''),
        sa.Column('version', sa.Text(), nullable=False),
        sa.Column('revision', sa.Integer(), nullable=False),
        sa.Column('updated_by', sa.Text(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('routing_layout_uid', 'source_cabinet_uid', 'destination_cabinet_uid', 'cable_type', name='uq_routing_storage_group'),
        sa.CheckConstraint("kind IN ('U_TURN','SLACK_STORAGE') AND owner_kind IN ('PASSAGE','CROSS_ROUTE','RACK_TRAY')", name='ck_routing_storage_kind'),
        sa.CheckConstraint('source_cabinet_uid != destination_cabinet_uid AND tier BETWEEN 1 AND 3 AND direction IN (-1,1)', name='ck_routing_storage_route'),
        sa.CheckConstraint('start_in >= 0 AND end_in > start_in AND (position_in IS NULL OR position_in BETWEEN start_in AND end_in)', name='ck_routing_storage_position'),
        sa.CheckConstraint('(extra_length_in IS NULL OR extra_length_in >= 0) AND revision > 0', name='ck_routing_storage_length'))
    op.create_index('ix_routing_cable_storage_routing_layout_uid', 'routing_cable_storage', ['routing_layout_uid'])


def downgrade():
    op.drop_table('routing_cable_storage')
