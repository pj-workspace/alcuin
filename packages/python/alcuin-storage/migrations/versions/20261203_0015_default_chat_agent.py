"""Identify the default Studio assistant independently of agent list order."""
from alembic import op
import sqlalchemy as sa

revision = "20261203_0015"
down_revision = "20261025_0014"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("agents", sa.Column("is_chat_default", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.execute("UPDATE agents SET is_chat_default = true WHERE workspace_id = 'ws_demo' AND id = 'agt_starter'")
    # Adopt unchanged assistants provisioned before the marker existed.
    op.execute("""UPDATE agents a SET is_chat_default = TRUE
        FROM agent_versions v, agent_versions starter
        WHERE a.workspace_id <> 'ws_demo' AND a.slug = 'alcuin-starter'
          AND a.status = 'draft' AND a.published_version_id IS NULL
          AND v.id = a.current_version_id AND v.version = 1
          AND starter.id = 'av_starter_1' AND v.definition_sha256 = starter.definition_sha256""")
    op.create_index("agents_workspace_chat_default", "agents", ["workspace_id"], unique=True, postgresql_where=sa.text("is_chat_default"))


def downgrade():
    op.drop_index("agents_workspace_chat_default", table_name="agents")
    op.drop_column("agents", "is_chat_default")
