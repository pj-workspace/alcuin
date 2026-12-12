export function responseDraftKey(workspaceId: string, threadId: string | null, runId: string, requestId: string) {
  if (!workspaceId || !threadId || !runId || !requestId) return null;
  return JSON.stringify([workspaceId, threadId, runId, requestId]);
}
