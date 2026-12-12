"use client";

import { createContext } from "react";
import { noAnswerUpdates } from "./answer-history";

export const AnswerHistoryContext = createContext(noAnswerUpdates);
