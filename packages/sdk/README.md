# @alcuin/sdk

Framework-neutral REST and resumable SSE client for Alcuin hosts. Configure the API origin
and Workspace explicitly; the package never reads application environment variables.

```ts
import { createAlcuinClient } from "@alcuin/sdk";

const alcuin = createAlcuinClient({
  baseUrl: "https://agents.example.com",
  workspaceId: "ws_example",
});
```

Studio operators can request a change when the `approval.required` event
contains `can_correct: true`. The fourth argument is an optional record-only
note. The fifth is an instruction to the model, allowed only with a denial.

```ts
await alcuin.decideApproval(runId, approvalId, "denied", undefined, "Use the second record.");
```

Continue reading the same run. Any new proposal requires a separate decision.
