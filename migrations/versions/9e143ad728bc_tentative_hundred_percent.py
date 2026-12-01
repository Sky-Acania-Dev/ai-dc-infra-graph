"""Allow a tentative 100% without resolving cable records."""
from alembic import op

revision = "9e143ad728bc"
down_revision = "8d032fc617ab"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("ck_cable_progress_estimates_percent", "cable_progress_estimates", type_="check")
    op.create_check_constraint("ck_cable_progress_estimates_percent", "cable_progress_estimates", "percent >= 0 AND percent <= 100")


def downgrade():
    # Require operators to revise/remove any tentative 100% records before downgrading;
    # the old constraint rejects them rather than silently discarding their reports.
    op.drop_constraint("ck_cable_progress_estimates_percent", "cable_progress_estimates", type_="check")
    op.create_check_constraint("ck_cable_progress_estimates_percent", "cable_progress_estimates", "percent >= 0 AND percent < 100")
