"""Store reported cable milestones with change and completion timestamps."""
from alembic import op
import sqlalchemy as sa

revision = "7c941be205af"
down_revision = "6e429ad182cf"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cable_milestones",
        sa.Column("cable_uid", sa.Text(), sa.ForeignKey("cables.uid", ondelete="CASCADE"), primary_key=True),
        sa.Column("milestone", sa.Text(), primary_key=True),
        sa.Column("percent", sa.Numeric(5, 2), nullable=False),
        sa.Column("changed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("reported_by", sa.Text(), sa.ForeignKey("users.uid")),
        sa.CheckConstraint("percent >= 0 AND percent <= 100", name="ck_cable_milestones_percent"),
        sa.CheckConstraint("milestone IN ('printed', 'labeled', 'layout', 'routed', 'patched', 'dressed')", name="ck_cable_milestones_name"),
    )


def downgrade():
    op.drop_table("cable_milestones")
