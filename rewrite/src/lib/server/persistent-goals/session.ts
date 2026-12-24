import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  LiveDoc,
  type Harness,
  type Conversation,
  type LiveState,
  type Tx,
  type CommitChange,
  type TaskRecord,
  type TaskId,
} from "@earendil-works/pi-durable";
import type { ConversationSnapshot } from "../../contracts";
import type { Goal, GoalCommand, PendingDecision } from "../../persistent-goals";
import { ApiError } from "../errors";
import { advance, arm, command, digest, Goals, prompt, type State, type Wake } from "./state";
import { Answer, Approval } from "./tools";
import { hour, minute } from "./time";
import type { GoalCatalogue } from "./catalogue";

export type InputOptions =
  | { timezone?: string; wake?: never; answerTask?: never }
  | { wake: Wake; timezone?: never; answerTask?: never }
  | { answerTask: number; timezone?: never; wake?: never };

// The chat session owns admission and the Harness. Goal state, wake delivery
// and parked tools stay behind this per-conversation boundary.
export async function connectGoals({
  id,
  harness,
  root,
  catalogue,
  live,
  now,
  submit,
}: {
  id: string;
  harness: Harness;
  root: Conversation;
  catalogue: GoalCatalogue;
  live: () => LiveState | undefined;
  now: () => number;
  submit: (requestId: string, content: string, options: InputOptions) => Promise<{ id: string }>;
}) {
  let closed = false;
  let currentGoals = await harness.snapshot(Goals, root.id, context);

  const approvals = new Map<number, PendingDecision>();
  function trackApproval(task: TaskRecord<unknown, unknown, unknown>) {
    const key =
      task.state.status === "sleeping"
        ? task.state.signals?.find((s) => s.signal === Approval.name)?.key
        : undefined;
    const args = key && task.memos?.["approval.args." + key];
    if (key && args)
      approvals.set(task.id, {
        taskId: task.id,
        key,
        name: "",
        arguments: JSON.parse(String(args)),
        kind: "approval",
      });
    else approvals.delete(task.id);
  }
  for (const slot of live()?.tools ?? []) {
    if (slot.status === "sleeping" && slot.taskId) {
      const task = await harness.getTask(slot.taskId, context);
      if (task) trackApproval(task);
    }
  }
  let draining: Promise<void> | undefined;
  let alarm = currentGoals?.alarm;
  let indexed = "";
  function reconcile() {
    if (closed) return;
    const s = currentGoals;
    if (alarm && alarm !== s?.alarm) void harness.abortTask(alarm as TaskId, context).catch(() => {});
    alarm = s?.alarm;
    if (s || !indexed) {
      const sleeping = live()?.tools?.find((slot) => slot.status === "sleeping");
      const attention = sleeping
        ? sleeping.name === "ask_user"
          ? "question"
          : "approval"
        : s?.error
          ? "error"
          : null;
      const key = JSON.stringify([s?.goals.map((g) => [g.id, g.revision]), attention, s?.lastReport]);
      if (indexed !== key) {
        try {
          catalogue.sync(id, s?.goals ?? [], attention, s?.lastReport ?? null);
          indexed = key;
        } catch (error) {
          // A projection failure must not stop outbox recovery or the chat watch.
          console.error("Goal index update failed", id, error);
        }
      }
    }

    if (!s?.pending || draining) return;
    const wake = s.pending;
    draining = drain(s, wake).then(
      () => {
        draining = undefined;
        reconcile();
      },
      () => {
        draining = undefined;
        catalogue.failure(id);
      },
    );
  }
  async function drain(state: State, wake: Wake) {
    try {
      await submit(wake.requestId, prompt(state, wake), { wake });
    } catch (error) {
      if (closed) return;
      await root.commit(async (tx) => {
        const doc = await tx.doc(Goals, root.id);
        if (doc.pending?.requestId !== wake.requestId) return;
        const busy = error instanceof ApiError && error.code === "BUSY";
        if (!busy) doc.error = error instanceof ApiError ? error.code : "ADMISSION_FAILED";
        const at = now();
        await arm(tx, root.id, doc, at, at + (busy ? 5 * minute : hour));
      }, context);
    }
  }

  return {
    reconcile,
    async close() {
      closed = true;
      await draining;
    },
    observe(change: CommitChange) {
      if (change.type === "task") trackApproval(change.value);
      if (
        change.type === "document" &&
        change.record.kind === Goals.definition.kind &&
        change.conversationId === root.id
      ) {
        currentGoals = change.kind === "change" ? (change.value as State) : undefined;
        queueMicrotask(reconcile);
        return true;
      }

      return false;
    },

    project(result: ConversationSnapshot, live?: LiveState) {
      const s = currentGoals;
      if (s) {
        result.goals = s.goals;
        result.schedules = s.schedules;
        if (s.error) result.goalError = s.error;
      }
      const pending: PendingDecision[] = [];
      for (const slot of live?.tools ?? []) {
        if (slot.status !== "sleeping" || !slot.taskId) continue;
        if (slot.name === "ask_user") {
          const call = result.entries.findLast((e) => e.id.endsWith(":" + slot.callId));
          pending.push({
            kind: "question",
            taskId: slot.taskId,
            name: slot.name,
            key: "answer",
            arguments: call?.toolArguments ?? {},
          });
        } else {
          const approval = approvals.get(slot.taskId);
          if (approval) pending.push({ ...approval, name: slot.name });
        }
      }
      if (pending.length) result.pending = pending;
    },
    async beforeInput(tx: Tx, requestId: string, content: string, { wake, answerTask }: InputOptions) {
      const goals = await tx.doc(Goals, root.id);
      const receipt = goals.answers[digest(requestId)];
      if (receipt) {
        if (receipt.hash !== digest(content) || (answerTask && String(answerTask) !== receipt.id))
          throw new ApiError(409, "REQUEST_CONFLICT", "Answer already submitted");
        return { id: receipt.id };
      }
      const live = await tx.doc(LiveDoc, root.id);
      if (wake) {
        if (goals.pending?.requestId !== requestId) return { id: requestId };
        if (live.run) throw new ApiError(409, "BUSY", "Conversation is busy");
        const retry = catalogue.reserve(id, id + ":" + requestId, now());
        if (retry !== null) {
          goals.error = "Daily limit reached";
          await arm(tx, root.id, goals, now(), retry);
          return { id: requestId };
        }
      } else {
        const question = live.tools?.find(
          (slot) =>
            slot.status === "sleeping" &&
            slot.name === "ask_user" &&
            (!answerTask || slot.taskId === answerTask),
        );
        if (question?.taskId) {
          if ((await tx.signal(question.taskId, Answer, "answer", content)) !== "delivered")
            throw new ApiError(409, "QUESTION_CLOSED", "Question closed");
          const result = { id: String(question.taskId) };
          goals.answers[digest(requestId)] = {
            ...result,
            hash: digest(content),
          };
          return result;
        }
        if (answerTask) throw new ApiError(409, "QUESTION_CLOSED", "Question closed");
      }
      return undefined;
    },
    async admit(tx: Tx, requestId: string, content: string, { wake, timezone }: InputOptions) {
      const goals = await tx.doc(Goals, root.id);
      if (wake && goals.pending?.requestId !== requestId) return requestId;
      if (!wake || wake.schedule) goals.quietStreak = 0;
      if (timezone) {
        new Intl.DateTimeFormat("en", { timeZone: timezone });
        goals.timezone = timezone;
      }
      const submissionId = await root.admit(tx, {
        type: "input",
        requestId,
        content,
        whenBusy: wake ? "reject" : "followUp",
        ...(wake
          ? {
              entry: {
                kind: wake.schedule ? "app.scheduled" : "app.heartbeat",
                data: wake,
              },
            }
          : {}),
      });
      if (wake) {
        advance(goals, wake, now());
        await arm(tx, root.id, goals, now());
      }

      return String(submissionId);
    },
    commands: {
      answer: (answerTask: number, content: string, requestId: string) =>
        submit(requestId, content, { answerTask }),
      async importGoal(goal: Goal, history: string) {
        await root.commit(async (tx) => {
          const s = await tx.doc(Goals, root.id);
          if (s.goals.some((g) => g.id === goal.id)) return;
          await root.admit(tx, {
            type: "write",
            requestId: "import:" + goal.id,
            entry: { kind: "app.v1-import", data: history },
          });
          s.goals.push(goal);
        }, context);
      },
      async cancelSchedule(id: string) {
        await root.commit(async (tx) => {
          const s = await tx.doc(Goals, root.id);
          if (!s.schedules.some((item) => item.id === id)) return;
          s.schedules = s.schedules.filter((item) => item.id !== id);
          await arm(tx, root.id, s, now());
        }, context);
      },
      async approve(taskId: number, key: string, allow: boolean) {
        await root.commit(async (tx) => {
          const task = await tx.task(taskId as TaskId);
          const live = await tx.doc(LiveDoc, root.id);
          // A recovered gate may already be rerunning its checks when the user replies.
          const deadline = task?.memos?.["approval.until." + key];
          if (
            !live.tools?.some((slot) => slot.taskId === taskId) ||
            typeof deadline !== "number" ||
            deadline <= now() ||
            (await tx.signal(taskId as TaskId, Approval, key, allow)) !== "delivered"
          )
            throw new ApiError(409, "APPROVAL_CLOSED", "Approval no longer pending");
        }, context);
      },
      async command(goalId: string, c: GoalCommand) {
        const { result, abort } = await root.commit(async (tx) => {
          const live = await tx.doc(LiveDoc, root.id);
          const input = live.run?.first ? await tx.entry(live.run.first) : undefined;
          const s = await tx.doc(Goals, root.id);
          const before = s.generation;
          const result = await command(tx, root.id, goalId, c, catalogue.count, now());
          const affected = input?.kind === "app.heartbeat" ? (input.data as Wake).goals : [];
          const abort =
            before !== s.generation &&
            affected.includes(goalId) &&
            !s.goals.some((g) => g.id !== goalId && affected.includes(g.id) && g.status === "active")
              ? live.run?.taskId
              : undefined;
          return { result, abort };
        }, context);
        if (abort) await harness.abortTask(abort, context);
        return result;
      },
    },
  };
}
export type GoalCommands = Awaited<ReturnType<typeof connectGoals>>["commands"];
