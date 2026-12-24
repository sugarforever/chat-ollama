import { randomUUID } from "node:crypto";
import { defineSignal, LiveDoc, type ToolRegistration } from "@earendil-works/pi-durable";
import { Type as T, type Static, type TObject } from "@sinclair/typebox";
import { Temporal } from "@js-temporal/polyfill";
import { arm, checkCapacity, Goals, type State } from "./state";
import { hour, minute, nextCronFire } from "./time";
import type { Goal } from "../../persistent-goals";

export const Answer = defineSignal({
  name: "app.user-answer",
  version: 1,
  schema: { type: "string" } as const,
});
export const Approval = defineSignal({
  name: "app.approval",
  version: 1,
  schema: { type: "boolean" } as const,
});
const result = (text: string) => ({
  output: [{ type: "text" as const, text }],
});
const text = T.String({ maxLength: 4000 });
const required = T.String({ minLength: 1, maxLength: 4000, pattern: "\\S" });
const title = T.String({ minLength: 1, maxLength: 120, pattern: "\\S" });
const date = T.Optional(T.Union([T.String({ description: "ISO 8601 with UTC offset" }), T.Null()]));
const fields = {
  context: T.Optional(text),
  nextStep: T.Optional(text),
  currentState: T.Optional(text),
  nextCheck: date,
  deadline: date,
};
function instant(value: string | null | undefined) {
  return value == null ? null : Temporal.Instant.from(value).epochMilliseconds;
}
function next(value: string | null | undefined, now: number) {
  const at = instant(value);
  return at === null ? null : Math.min(now + 90 * 24 * hour, Math.max(now + minute, at));
}
function mutation<S extends TObject>(
  name: string,
  description: string,
  parameters: S,
  change: (s: State, args: Static<S>, now: number, run: number) => unknown,
): ToolRegistration {
  return {
    name,
    description,
    parameters,
    replay: "safe",
    executionMode: "sequential",
    async execute(args, api, ctx) {
      const response = await api.commit(async (tx) => {
        const s = await tx.doc(Goals, api.conversationId);
        const live = await tx.doc(LiveDoc, api.conversationId);
        const key = String(api.taskId);
        if (s.toolResults[key]) return s.toolResults[key];
        const now = api.now();
        const value = JSON.stringify(change(s, args as Static<S>, now, live.run!.first ?? live.run!.taskId));
        // Sequential mutations only need the latest receipt for crash replay.
        s.toolResults = { [key]: value };
        await arm(tx, api.conversationId, s, now);
        return value;
      }, ctx);
      return result(response);
    },
  };
}
export function goalTools(conversationId: string, count: () => number): ToolRegistration[] {
  return [
    mutation(
      "set_goal",
      "Draft a persistent goal. Never include secrets. Ask the user to click Start before working on it.",
      T.Object({ title, outcome: required, ...fields }),
      (s, a, now, run) => {
        if (s.lastDraft === run) throw Error("Only one draft per run");
        const open = checkCapacity(s, count);
        const normalize = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");
        if (open.some((g) => normalize(g.title) === normalize(a.title)))
          throw Error("Update the existing goal instead");
        const goal: Goal = {
          id: randomUUID(),
          conversationId,
          title: a.title.trim(),
          outcome: a.outcome,
          context: a.context ?? "",
          currentState: a.currentState ?? "",
          nextStep: a.nextStep ?? "",
          nextCheck: next(a.nextCheck, now),
          deadline: instant(a.deadline),
          timezone: s.timezone,
          status: "draft",
          createdAt: now,
          updatedAt: now,
          revision: 1,
          generation: 0,
          resolution: null,
          lastCheck: null,
        };
        s.lastDraft = run;
        s.goals.push(goal);
        return { goal };
      },
    ),
    mutation(
      "update_goal",
      "Update a goal using its latest revision. Include lastCheckNote for heartbeats. Verify completion with evidence. Waiting or failure is not completion. Read returned nextCheck for date adjustments.",
      T.Object({
        goalId: T.String(),
        revision: T.Integer(),
        title: T.Optional(title),
        outcome: T.Optional(required),
        ...fields,
        lastCheckNote: T.Optional(required),
        status: T.Optional(T.Union([T.Literal("completed"), T.Literal("abandoned")])),
        resolution: T.Optional(
          T.Object({
            summary: required,
            evidence: T.Array(T.String({ minLength: 1, maxLength: 500 }), {
              maxItems: 10,
            }),
          }),
        ),
      }),
      (s, a, now) => {
        const g = s.goals.find((g) => g.id === a.goalId);
        if (!g || g.status !== "active") throw Error("Goal is missing or inactive");
        if (g.revision !== a.revision) throw Error("Stale revision: " + JSON.stringify(g));
        if (a.status) {
          if (!a.resolution || (a.status === "completed" && !a.resolution.evidence.length))
            throw Error("Resolution and completion evidence required");
          g.status = a.status;
          g.resolution = {
            summary: a.resolution.summary,
            evidence: a.resolution.evidence,
            at: now,
          };
        }
        for (const field of ["title", "outcome", "context", "currentState", "nextStep"] as const)
          if (a[field] !== undefined) g[field] = a[field];
        if (a.lastCheckNote) g.lastCheck = { at: now, note: a.lastCheckNote };
        if (a.nextCheck !== undefined) g.nextCheck = next(a.nextCheck, now);
        if (a.deadline !== undefined) g.deadline = instant(a.deadline);
        g.revision++;
        g.updatedAt = now;
        return { goal: g };
      },
    ),
    mutation(
      "schedule",
      "Schedule a user-requested task here, never goal polling. Choose inMinutes or five-field cron with a single minute.",
      T.Object({
        task: required,
        inMinutes: T.Optional(T.Integer({ minimum: 1, maximum: 43200 })),
        cron: T.Optional(T.String({ minLength: 1, maxLength: 128 })),
        timezone: T.Optional(T.String()),
      }),
      (s, a, now) => {
        if (s.schedules.length >= 20 || (a.inMinutes === undefined) === (a.cron === undefined))
          throw Error("Use one schedule type, maximum 20 schedules");
        const timezone = a.timezone ?? s.timezone;
        Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone);
        const item = {
          id: randomUUID(),
          task: a.task,
          timezone,
          cron: a.cron ?? null,
          at: a.cron ? nextCronFire(a.cron, timezone, now) : now + a.inMinutes! * minute,
        };
        s.schedules.push(item);
        return item;
      },
    ),
    {
      name: "list_schedules",
      description: "List this conversation's schedules",
      parameters: T.Object({}),
      replay: "safe",
      async execute(_, api, ctx) {
        return result(JSON.stringify((await api.snapshot(Goals, api.conversationId, ctx))?.schedules ?? []));
      },
    },
    mutation("cancel_schedule", "Cancel a schedule by id", T.Object({ id: T.String() }), (s, a) => {
      if (!s.schedules.some((item) => item.id === a.id)) throw Error("Unknown schedule");
      s.schedules = s.schedules.filter((item) => item.id !== a.id);
      return { cancelled: a.id };
    }),
    {
      name: "ask_user",
      description: "Pause when unattended work requires a user answer. Do not repeat expired questions.",
      parameters: T.Object({
        question: required,
        choices: T.Optional(T.Array(required, { maxItems: 10 })),
        expiresInHours: T.Optional(T.Integer({ minimum: 1, maximum: 168 })),
      }),
      replay: "safe",
      executionMode: "sequential",
      async execute(args, api, ctx) {
        const answer = await api.readSignal(Answer, "answer", ctx);
        if (answer)
          return result(
            JSON.stringify(answer.kind === "expired" ? { expired: true } : { answer: answer.value }),
          );
        const until = await api.memo(
          "deadline",
          api.now() + ((args as { expiresInHours?: number }).expiresInHours ?? 24) * hour,
          ctx,
        );
        return { kind: "sleep", signals: [Answer.key("answer")], until };
      },
    },
  ];
}
