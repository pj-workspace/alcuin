"""Keep the operator's selected model provider across durable Task execution."""

import sqlalchemy as sa
from alembic import op

revision = "20261203_0018"
down_revision = "20261203_0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("provider_override", sa.Text(), nullable=True))
    op.create_check_constraint(
        "tasks_provider_override_check", "tasks",
        "provider_override IS NULL OR provider_override IN ('deepseek', 'openai-compatible')",
    )


def downgrade() -> None:
    op.drop_constraint("tasks_provider_override_check", "tasks", type_="check")
    op.drop_column("tasks", "provider_override")
