import { createContext } from "react";

export const ReplyActivityContext = createContext<{
  threadId: string;
  open(runId: string): void;
} | null>(null);
