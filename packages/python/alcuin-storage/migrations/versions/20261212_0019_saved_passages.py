"""Save assistant passage pointers without duplicating conversation text."""

import sqlalchemy as sa
from alembic import op

revision = "20261212_0019"
down_revision = "20261203_0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_passages",
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("workspace_id", sa.Text(), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("thread_id", sa.Text(), sa.ForeignKey("threads.id"), nullable=False),
        sa.Column("run_id", sa.Text(), sa.ForeignKey("runs.id"), nullable=False),
        sa.Column("message_id", sa.Text(), sa.ForeignKey("messages.id", ondelete="CASCADE"), nullable=False),
        sa.Column("start_offset", sa.Integer(), nullable=False),
        sa.Column("end_offset", sa.Integer(), nullable=False),
        sa.Column("source_digest", sa.Text(), nullable=False),
        sa.Column("saved_at", sa.Text(), nullable=False),
        sa.CheckConstraint("start_offset >= 0 AND end_offset - start_offset BETWEEN 1 AND 1200"),
        sa.UniqueConstraint("workspace_id", "thread_id", "run_id", "start_offset", "end_offset"),
    )
    op.create_index("idx_saved_passages_workspace_time", "saved_passages", ["workspace_id", "saved_at", "id"])
    op.create_index("idx_saved_passages_message", "saved_passages", ["message_id"])


def downgrade() -> None:
    op.drop_table("saved_passages")
