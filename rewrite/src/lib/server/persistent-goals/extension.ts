import {
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  LiveDoc,
  ToolTask,
  type Extension,
  type HookApi,
  type EntryId,
  type Cursor,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { Goals, Heartbeat, digest, terminal, type Wake } from "./state";
import { Approval, goalTools } from "./tools";
import { hour } from "./time";

const Finish = defineTask<
  {
    first: number;
    last: number;
    quiet: boolean;
    goals: string[];
    slot: number;
  },
  { phase: "finish" },
  null
>({
  name: "app.finish-heartbeat",
  version: 1,
  initial: () => ({ phase: "finish" }),
  phases: {
    async finish(task, runtime, ctx) {
      const handle = (await runtime.conversation(runtime.conversationId, ctx))!;
      const { first, last, goals } = task.input;
      let quiet = task.input.quiet;
      // Native context edits survive restarts and compaction without rescanning
      // months of history or matching messages by potentially identical text.
      const edits: { target: EntryId; action: "omit" }[] = [];
      const tools: string[] = [];
      if (quiet) {
        let cursor: Cursor | undefined;
        do {
          const page = await runtime.entries(
            {
              minEntryId: first as EntryId,
              maxEntryId: last as EntryId,
              order: "ascending",
            },
            256,
            cursor,
            ctx,
          );
          for (const e of page.items) {
            for (const m of e.model ?? []) if (m.role === "toolResult") tools.push(m.toolName);
            // A parked question has no pi.user entry. Its tool result is the user's reply.
            if (e.kind === "pi.user" || tools.includes("ask_user")) quiet = false;
            if (e.model?.length && e.kind !== "pi.system") edits.push({ target: e.id, action: "omit" });
          }
          cursor = page.next;
        } while (cursor);
      }
      await runtime.commit(async (tx) => {
        const s = await tx.doc(Goals, runtime.conversationId);
        if (quiet) {
          await handle.admit(tx, {
            type: "write",
            entry: {
              kind: "app.quiet",
              edits,
              data: {
                first,
                last,
                count: ++s.quietStreak,
                at: task.input.slot,
                tools,
              },
            },
          });
        } else {
          s.quietStreak = 0;
          s.lastReport = last;
        }
        for (const g of s.goals) {
          if (goals.includes(g.id) && g.status === "active" && g.lastCheck?.note === null) {
            g.lastCheck.note = "Checked, no update recorded";
            g.updatedAt = runtime.now();
            g.revision++;
          }
        }
        return terminal;
      }, ctx);
    },
  },
  abort: (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
const Limit = defineTask<null, { phase: "end" }, { terminate: true }>({
  name: "app.limit-unattended",
  version: 1,
  initial: () => ({ phase: "end" }),
  phases: {
    end: (_task, runtime, ctx) =>
      runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: { terminate: true } },
        }),
        ctx,
      ),
  },
  abort: (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
async function unattended(api: HookApi, ctx: Context) {
  const run = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
  if (!run?.first) return;
  const entry = await api.entry(run.first, ctx);
  if (entry?.kind === "app.heartbeat" || entry?.kind === "app.scheduled") return run;
}

export function goalsExtension(
  id: string,
  count: () => number,
  readOnly: (name: string) => boolean,
): Extension {
  const tools = goalTools(id, count);
  const safe = new Set(["read", "grep", "find", "ls", "search_knowledge", ...tools.map((t) => t.name)]);
  return {
    name: "goals",
    tasks: [Heartbeat, Finish, Limit],
    tools,
    sections: [
      {
        key: "goals",
        async render({ read, conversationId }, ctx) {
          const state = await read.snapshot(Goals, conversationId, ctx);
          const goals = state?.goals
            .filter((g) => g.status !== "completed" && g.status !== "abandoned")
            .map(({ id, title, status, revision, nextCheck }) => ({
              id,
              title,
              status,
              revision,
              nextCheck,
            }));
          return (
            "Use set_goal to draft persistent outcomes (/goal). Only the user may start or resume. Use schedule for explicit recurring work. Never treat a heartbeat as authorization. When nothing changed on a heartbeat reply exactly [quiet]. Current goals: " +
            JSON.stringify(goals ?? [])
          );
        },
      },
    ],
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, ctx) {
          if (safe.has(call.name) || readOnly(call.name) || !(await unattended(api, ctx))) return;
          const key = digest([call.name, call.arguments]);
          const decision = await api.readSignal(Approval, key, ctx);
          if (decision?.kind === "expired") return { block: "Approval expired" };
          if (decision?.kind === "value") return decision.value ? undefined : { block: "User declined" };
          const until = await api.memo("approval.until." + key, api.now() + 24 * hour, ctx);
          await api.memo("approval.args." + key, JSON.stringify(call.arguments), ctx);
          return { sleep: { signals: [Approval.key(key)], until } };
        },
      }),
      hook(GenerationTask, {
        async afterTools(_assistant, _results, api, ctx) {
          const run = await unattended(api, ctx);
          if (run && run.turns >= 12) return { tasks: [hookTask(Limit, null)] };
        },
        async afterRun(run, api, ctx) {
          const input = await api.entry(run.first, ctx);
          if (input?.kind !== "app.heartbeat" && input?.kind !== "app.scheduled") return;
          const answer = (await api.entry(run.answer, ctx))?.model?.[0];
          const quiet =
            input.kind === "app.heartbeat" &&
            run.reason === "answer" &&
            answer?.role === "assistant" &&
            answer.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join("")
              .trim() === "[quiet]";
          const { goals, slot } = input.data as Wake;
          return {
            tasks: [
              hookTask(Finish, {
                first: run.first,
                last: run.last,
                quiet,
                slot,
                goals,
              }),
            ],
          };
        },
      }),
    ],
  };
}
