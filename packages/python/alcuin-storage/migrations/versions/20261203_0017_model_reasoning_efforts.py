"""Allow model-specific reasoning levels in durable Task profiles."""

from alembic import op

revision = "20261203_0017"
down_revision = "20261203_0016"
branch_labels = None
depends_on = None


def _replace_constraint(levels: str) -> None:
    op.drop_constraint("tasks_reasoning_effort_check", "tasks", type_="check")
    op.create_check_constraint(
        "tasks_reasoning_effort_check", "tasks",
        f"reasoning_effort IS NULL OR reasoning_effort IN ({levels})",
    )


def upgrade() -> None:
    _replace_constraint("'none', 'low', 'medium', 'high', 'xhigh', 'max'")


def downgrade() -> None:
    # PostgreSQL will reject the downgrade if any Task still uses a new level.
    _replace_constraint("'none', 'low', 'medium', 'high'")
