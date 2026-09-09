// SPDX-License-Identifier: GPL-3.0-only
// Minimal structural adapter for the vendored Chatbox utilities.
// The application boundary accepts text only; other part types are represented
// here so upstream sequencing keeps its original behavior.
export type ContentPart =
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'image' }
  | { type: 'tool-call'; state: string };

export type Message = {
  id: string;
  role: 'system' | 'user' | 'assistant';
  contentParts: ContentPart[];
  timestamp?: number;
  files?: unknown[];
  links?: unknown[];
  steered?: boolean;
  isSummary?: boolean;
  isForkMarker?: boolean;
  finishReason?: string;
};
