import { createHash } from "node:crypto";
import { defineDoc, defineTask, LiveDoc, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import { z } from "zod";
import type { Goal, GoalCommand, Schedule } from "../../persistent-goals";
import { ApiError } from "../errors";
import { hour, minute, nextCronFire } from "./time";

export type Wake = {
  requestId: string;
  slot: number;
  goals: string[];
  schedule: string | null;
};
export type State = {
  goals: Goal[];
  schedules: Schedule[];
  generation: number;
  alarm: number | null;
  pending: Wake | null;
  error: string | null;
  lastReport: number | null;
  quietStreak: number;
  receipts: Record<string, { hash: string; result: Goal }>;
  answers: Record<string, { hash: string; id: string }>;
  lastDraft: number | null;
  toolResults: Record<string, string>;
  timezone: string;
};
export const Goals = defineDoc<State>({
  kind: "app.persistent-goals",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    goals: [],
    schedules: [],
    generation: 0,
    alarm: null,
    pending: null,
    error: null,
    lastReport: null,
    quietStreak: 0,
    receipts: {},
    answers: {},
    lastDraft: null,
    toolResults: {},
    timezone: "UTC",
  }),
  checkpointWhen: () => true,
});
export const digest = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : v,
      ),
    )
    .digest("hex");
export const terminal = {
  status: "terminal",
  outcome: { status: "completed", result: null },
} as const;
export function dueAt(g: Goal) {
  return g.status !== "active" ? Infinity : (g.nextCheck ?? (g.lastCheck ? g.lastCheck.at + hour : 0));
}
function nextTime(s: State, now: number) {
  const next = Math.min(...s.goals.map(dueAt), ...s.schedules.map((item) => item.at));
  return next <= now ? now : Math.ceil(next / minute) * minute;
}

export const Heartbeat = defineTask<{ generation: number; at: number }, { phase: "wait" | "tick" }, null>({
  name: "app.goal-heartbeat",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (task, runtime, ctx) => runtime.sleepUntil(task.input.at, { phase: "tick" }, ctx),
    tick: (task, runtime, ctx) =>
      runtime.commit(async (tx) => {
        const s = await tx.doc(Goals, runtime.conversationId);
        if (s.generation !== task.input.generation) return terminal;
        const now = runtime.now();
        const scheduled = s.schedules.find((item) => item.at <= now);
        const goals = scheduled ? [] : s.goals.filter((g) => dueAt(g) <= now).map((g) => g.id);
        if (!scheduled && !goals.length) {
          const until = nextTime(s, now);
          if (Number.isFinite(until)) return { status: "sleeping", until, checkpoint: { phase: "tick" } };
          s.alarm = null;
          return terminal;
        }
        const live = await tx.doc(LiveDoc, runtime.conversationId);
        if (live.run)
          return {
            status: "sleeping",
            until: now + 5 * minute,
            checkpoint: { phase: "tick" },
          };
        s.pending = {
          requestId: "unattended:" + s.generation + ":" + task.input.at,
          slot: now,
          goals,
          schedule: scheduled?.id ?? null,
        };
        s.alarm = null;
        return terminal;
      }, ctx),
  },
  abort: (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export async function arm(tx: Tx, id: ConversationId, s: State, now: number, earliest = now) {
  s.generation++;
  s.pending = null;
  const at = Math.max(earliest, nextTime(s, now));
  s.alarm = Number.isFinite(at)
    ? await tx.createTask(
        Heartbeat,
        { generation: s.generation, at },
        {
          ownership: { kind: "conversation" },
          conversationId: id,
          background: true,
        },
      )
    : null;
}

export function advance(s: State, wake: Wake, now: number) {
  s.error = null;
  if (wake.schedule) {
    const item = s.schedules.find((item) => item.id === wake.schedule)!;
    if (item.cron) item.at = nextCronFire(item.cron, item.timezone, now);
    else s.schedules = s.schedules.filter((i) => i.id !== item.id);
  }
  for (const g of s.goals)
    if (wake.goals.includes(g.id)) {
      // Consume this slot even if the provider fails or the process is stopped.
      g.nextCheck = null;
      g.lastCheck = { at: now, note: null };
      g.updatedAt = now;
      g.revision++;
    }
}

export function prompt(s: State, wake: Wake) {
  if (wake.schedule) return "Scheduled task: " + s.schedules.find((i) => i.id === wake.schedule)!.task;
  return [
    "Unattended heartbeat. Update each due goal with update_goal and lastCheckNote. Report meaningful progress, completion or a blocker. Otherwise reply exactly [quiet]. Never repeat a notification. A heartbeat grants no approval.",
    ...s.goals
      .filter((g) => wake.goals.includes(g.id))
      .map((g) =>
        JSON.stringify({
          ...g,
          revision: g.revision + 1,
          now: new Date(wake.slot).toLocaleString("en-US", {
            timeZone: g.timezone,
          }),
        }),
      ),
  ].join("\n");
}
const text = z.string().max(4000);
const instant = z.number().int().min(0).max(8640000000000000).nullable();
const edit = z
  .object({
    title: z.string().trim().min(1).max(120),
    outcome: text.trim().min(1),
    context: text,
    currentState: text,
    nextStep: text,
    nextCheck: instant,
    deadline: instant,
  })
  .partial()
  .strict();
export function checkCapacity(s: State, count: () => number) {
  const open = s.goals.filter((g) => g.status !== "completed" && g.status !== "abandoned");
  if (open.length >= 20 || count() >= 200) throw new ApiError(429, "GOAL_LIMIT", "Goal limit reached");
  return open;
}

export async function command(
  tx: Tx,
  id: ConversationId,
  goalId: string,
  c: GoalCommand,
  count: () => number,
  now: number,
) {
  const s = await tx.doc(Goals, id);
  const key = digest([goalId, c.requestId]),
    hash = digest(c),
    prior = s.receipts[key];
  if (prior) {
    if (prior.hash !== hash) throw new ApiError(409, "REQUEST_CONFLICT", "Request ID already used");
    return JSON.parse(JSON.stringify(prior.result)) as Goal;
  }
  const g = s.goals.find((g) => g.id === goalId);
  if (!g) throw new ApiError(404, "GOAL_NOT_FOUND", "Goal not found");
  const valid: Record<GoalCommand["action"], Goal["status"][]> = {
    start: ["draft"],
    pause: ["active"],
    resume: ["paused"],
    done: ["active"],
    check: ["active"],
    reopen: ["completed", "abandoned"],
    edit: ["draft", "active", "paused"],
    delete: ["active", "paused", "completed", "abandoned", "draft"],
  };
  if (
    g.revision !== c.expectedRevision ||
    !Object.hasOwn(valid, c.action) ||
    !valid[c.action].includes(g.status)
  )
    throw new ApiError(409, "GOAL_CONFLICT", "Goal changed or action unavailable");
  if (c.action === "reopen") checkCapacity(s, count);
  switch (c.action) {
    case "edit": {
      const patch = edit.safeParse(c.patch);
      if (!patch.success) throw new ApiError(400, "INVALID_INPUT", "Invalid goal patch");
      Object.assign(g, patch.data);
      break;
    }
    case "done":
      g.status = "completed";
      g.resolution = { at: now, summary: "Marked done by user", evidence: [] };
      break;
    case "pause":
      g.status = "paused";
      break;
    case "check":
      g.nextCheck = now;
      break;
    case "delete":
      break;
    default:
      g.status = "active";
      g.resolution = null;
  }
  g.revision++;
  g.generation++;
  g.updatedAt = now;
  const result = JSON.parse(JSON.stringify(g)) as Goal;
  s.receipts[key] = { hash, result };
  if (c.action === "delete") s.goals = s.goals.filter((g) => g.id !== goalId);
  s.error = null;
  await arm(tx, id, s, now);
  return result;
}
