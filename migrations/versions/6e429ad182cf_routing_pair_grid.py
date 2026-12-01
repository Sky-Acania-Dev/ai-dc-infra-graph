"""Store an optional nested rack-pair grid recipe alongside sectional cells."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = '6e429ad182cf'
down_revision = '5f2417cd2b88'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('routing_bundle_contents', sa.Column('pair_grid', JSONB(), nullable=True))


def downgrade():
    op.drop_column('routing_bundle_contents', 'pair_grid')
