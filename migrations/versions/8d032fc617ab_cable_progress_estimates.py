"""Persist tentative progress for precisely scoped dashboard cells."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "8d032fc617ab"
down_revision = "7c941be205af"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cable_progress_estimates",
        sa.Column("project_uid", sa.Text(), sa.ForeignKey("projects.uid"), primary_key=True),
        sa.Column("cell_key", sa.Text(), primary_key=True),
        sa.Column("milestone", sa.Text(), primary_key=True),
        sa.Column("scope", postgresql.JSONB(), nullable=False),
        sa.Column("percent", sa.Numeric(5, 2), nullable=False),
        sa.Column("scope_token", sa.Text(), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("changed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reported_by", sa.Text(), sa.ForeignKey("users.uid"), nullable=False),
        sa.CheckConstraint("percent >= 0 AND percent < 100", name="ck_cable_progress_estimates_percent"),
        sa.CheckConstraint("milestone in ('printed','labeled','layout','routed','patched','dressed')", name="ck_cable_progress_estimates_milestone"),
    )


def downgrade():
    op.drop_table("cable_progress_estimates")
