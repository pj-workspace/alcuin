"""Store immutable branch origins and ordered, display-only history."""
from alembic import op
import sqlalchemy as sa

revision = "20261203_0016"
down_revision = "20261203_0015"
branch_labels = None
depends_on = None


def upgrade():
    for name, target in (("branch_thread_id", "threads.id"), ("branch_run_id", "runs.id"),
                         ("branch_message_id", "messages.id")):
        op.add_column("threads", sa.Column(name, sa.Text(), sa.ForeignKey(target)))
    op.add_column("threads", sa.Column("branch_request_id", sa.Text()))
    op.create_unique_constraint("threads_branch_retry_key", "threads",
                                ["workspace_id", "branch_thread_id", "branch_request_id"])
    op.create_table(
        "branch_history",
        sa.Column("thread_id", sa.Text(), sa.ForeignKey("threads.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("sequence", sa.Integer(), primary_key=True),
        sa.Column("source_thread_id", sa.Text(), sa.ForeignKey("threads.id"), nullable=False),
        sa.Column("source_run_id", sa.Text(), sa.ForeignKey("runs.id"), nullable=False),
        sa.Column("source_message_id", sa.Text(), sa.ForeignKey("messages.id"), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.CheckConstraint("role IN ('user', 'assistant')"),
    )


def downgrade():
    op.drop_table("branch_history")
    op.drop_constraint("threads_branch_retry_key", "threads", type_="unique")
    for name in ("branch_request_id", "branch_message_id", "branch_run_id", "branch_thread_id"):
        op.drop_column("threads", name)
