"""Store planned FDP circuit revisions independently of installed cable records."""

from alembic import op
import sqlalchemy as sa


revision = "5f2417cd2b88"
down_revision = "b42a91d6e8f0"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "fdp_circuit_designs",
        sa.Column("source_import_uid", sa.Text(), sa.ForeignKey("source_imports.uid"), primary_key=True),
        sa.Column("cable_uid", sa.Text(), primary_key=True),
        sa.Column("source_sheet", sa.Text(), nullable=False),
        sa.Column("source_row", sa.Integer(), nullable=False),
        sa.Column("a_port_uid", sa.Text(), nullable=False),
        sa.Column("z_port_uid", sa.Text(), nullable=False),
        sa.Column("a_fdp_port", sa.Text(), nullable=False),
        sa.Column("z_fdp_port", sa.Text(), nullable=False),
        sa.Column("a_fdp_rack_uid", sa.Text(), nullable=False),
        sa.Column("z_fdp_rack_uid", sa.Text(), nullable=False),
        sa.Column("cable_type", sa.Text(), nullable=False),
        sa.Column("a_optic", sa.Text(), nullable=False),
        sa.Column("z_optic", sa.Text(), nullable=False),
        sa.UniqueConstraint("source_import_uid", "a_fdp_port", name="uq_fdp_circuit_designs_a_fdp"),
        sa.UniqueConstraint("source_import_uid", "z_fdp_port", name="uq_fdp_circuit_designs_z_fdp"),
    )
    op.create_index("ix_fdp_circuit_designs_cable", "fdp_circuit_designs", ["cable_uid"])


def downgrade():
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM fdp_circuit_designs) THEN
            RAISE EXCEPTION 'Export FDP circuit designs before downgrading';
          END IF;
        END $$
    """)
    op.drop_table("fdp_circuit_designs")
