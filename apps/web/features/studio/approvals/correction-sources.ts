"use client";

import { createContext } from "react";
import type { ConversationTurn } from "../thread-session-reducer";

export const CorrectionSources = createContext<readonly ConversationTurn[]>([]);
