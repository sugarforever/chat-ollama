export type RunStatus =
  | "idle"
  | "running"
  | "cancelling"
  | "interrupted"
  | "failed";
import type { Goal, PendingDecision, Schedule } from "./persistent-goals";
export type PublicEntry = {
  source?: "heartbeat" | "scheduled";
  quietCount?: number;
  checks?: {at:number;tools:string[]}[];
  id: string;
  kind: "user" | "assistant" | "tool";
  content: string;
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  toolError?: boolean;
  uncertain?: boolean;
  toolStatus?: "pending" | "running" | "waiting" | "done";
  partial?: boolean;
  timestamp?: number;
};
export type QueuedMessage = {
  id: string;
  content: string;
  mode: "followUp" | "steer";
};
export type ConversationSnapshot = {
  goals?: Goal[];
  schedules?: Schedule[];
  pending?: PendingDecision[];
  goalError?: string;
  title?: string;
  queue?: QueuedMessage[];
  id: string;
  revision: string;
  selection?: ProviderSelection;
  mcpUncertainty?: string;
  status: RunStatus;
  // Safe, bounded reason for a failed run so the UI can explain it without upstream text.
  failureCategory?: "insufficient_balance";
  entries: PublicEntry[];
};
export type ProviderSelection = { providerId: string; modelId: string };
export type PublicProvider = {
  id: string;
  modelId: string;
  models?: string[];
  effectiveModel?: EffectiveModelMetadata;
  name: string;
  baseUrl: string;
  hasApiKey: boolean;
  service?: string;
  authMode?: "api_key" | "oauth" | "ambient" | "none";
  protocol?: string;
};
export type ConversationConfig = {
  // Optional only for pre-provider catalogue records and older creation clients.
  providerId?: string;
  modelId: string;
  knowledgeBaseIds: string[];
  mcpServerIds: string[];
  // Missing on older conversations means all global skills are available.
  excludedSkillIds?: string[];
  // A canonical path on the host running pi. Missing uses the managed workspace.
  workingDirectory?: string;
};
export type ConversationSummary = {
  title?: string;
  id: string;
  config: ConversationConfig;
  createdAt: string;
};
export type WorkingDirectoryListing = {
  path: string;
  parentPath: string | null;
  folders: { name: string; path: string }[];
};
export type StateEvent = { type: "snapshot"; snapshot: ConversationSnapshot };
export type SearchHit = {
  sourceId: string;
  documentId: string;
  title: string;
  text: string;
  page?: number;
  score: number;
};

// Endpoint capabilities per generation, independent of reply style or tool-output budgets.
export type ModelLimits = { contextWindow: number; maxTokens: number };
export type EffectiveModelMetadata = ModelLimits & {
  modelId: string;
  source: "catalog" | "config" | "default";
  costSource: "catalog" | "unknown";
  cost?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
};
