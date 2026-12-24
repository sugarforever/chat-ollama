export type Goal = {
  id: string;
  conversationId: string;
  title: string;
  outcome: string;
  context: string;
  currentState: string;
  nextStep: string;
  lastCheck: { at: number; note: string | null } | null;
  status: "draft" | "active" | "paused" | "completed" | "abandoned";
  nextCheck: number | null;
  timezone: string;
  deadline: number | null;
  resolution: { at: number; summary: string; evidence: string[] } | null;
  createdAt: number;
  updatedAt: number;
  revision: number;
  generation: number;
};
export type GoalCommand = {
  requestId: string;
  expectedRevision: number;
  action: "start" | "pause" | "resume" | "check" | "edit" | "done" | "reopen" | "delete";
  patch?: Partial<
    Pick<Goal, "title" | "outcome" | "context" | "currentState" | "nextStep" | "deadline" | "nextCheck">
  >;
};
export type Schedule = {
  id: string;
  task: string;
  cron: string | null;
  timezone: string;
  at: number;
};
export type PendingDecision = {
  taskId: number;
  kind: "question" | "approval";
  name: string;
  arguments: Record<string, unknown>;
  key: string;
};
export type GoalSummary = Pick<
  Goal,
  "id" | "conversationId" | "title" | "status" | "nextCheck" | "updatedAt"
> & { attention: PendingDecision["kind"] | "error" | null };
