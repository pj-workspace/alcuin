import type { ThreadBranchMessage } from "@alcuin/contracts";
import type { MessageReturnLocation } from "./message-search-location";

export interface BranchVisit {
  workspaceId: string;
  branchId: string;
  source: MessageReturnLocation;
  sequence?: number;
  messages: ThreadBranchMessage[];
  more: boolean;
}

let departing: BranchVisit | undefined;
let returning: BranchVisit | undefined;

// These destinations come from the loaded branch and its verified message records.
export function leaveBranch(visit: BranchVisit) {
  departing = visit;
  returning = undefined;
}

export function takeBranchVisit(threadId: string, runId: string, speaker: string) {
  const visit = departing;
  departing = undefined;
  if (visit?.source.threadId === threadId && visit.source.runId === runId && visit.source.speaker === speaker) return visit;
}

export function returnToBranch(visit: BranchVisit) {
  returning = visit;
}

export function branchReadingPlace(workspaceId: string, branchId: string) {
  if (returning?.workspaceId === workspaceId && returning.branchId === branchId) return returning;
}

export function clearBranchReadingPlace(visit: BranchVisit) {
  if (returning === visit) returning = undefined;
}
