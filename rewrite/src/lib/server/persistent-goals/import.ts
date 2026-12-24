import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Activities, Artifacts, GoalIndex, Goals } from "../goals/documents";
import type { Goal } from "../../persistent-goals";
import type { createSessionManager } from "../runtime/manager";

export async function importGoals(directory: string, manager: ReturnType<typeof createSessionManager>) {
  const source = join(directory, "goals.sqlite");
  const marker = join(directory, "goals.v1-imported");
  if (!existsSync(source) || existsSync(marker)) return;
  // SQLite backup includes committed WAL pages. Never migrate the original,
  // and never start a scheduler against the copy.
  const temp = await mkdtemp(join(directory, ".goal-import-"));
  const file = join(temp, "copy.sqlite");
  try {
    const original = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(original, file);
    } finally {
      original.close();
    }
    const session = createSession(await openNodeSqliteStorage(file));
    try {
      const index = await session.snapshot(GoalIndex, ctx);
      for (const id of index?.ids ?? []) {
        const state = await session.snapshot(Goals, id, ctx);
        const old = state?.goal;
        if (!state || !old || old.lifecycle === "cancelled") continue;
        const conversationId = "goal-" + id;
        const objective = old.agreement?.objective || old.originalText;
        const summary =
          (await session.snapshot(Activities, id + ":" + state.activities, ctx))?.value?.summary ?? "";
        const evidence: string[] = [];
        for (let i = Math.max(1, state.artifacts - 49); i <= state.artifacts; i++) {
          const item = (await session.snapshot(Artifacts, id + ":artifact:" + i, ctx))?.value;
          if (item?.goalId === id) evidence.push(item.content);
        }
        const now = Date.now();
        const goal: Goal = {
          id,
          conversationId,
          title: objective.slice(0, 120),
          outcome: [objective, ...(old.agreement?.criteria ?? [])].join("\n").slice(0, 4000),
          context: old.originalText.slice(0, 4000),
          currentState: summary.slice(0, 4000),
          nextStep: "",
          lastCheck: null,
          status: old.lifecycle === "completed" ? "completed" : "paused",
          nextCheck: null,
          timezone: old.agreement?.schedule?.timezone ?? "UTC",
          deadline: old.deadlineAt,
          resolution:
            old.lifecycle === "completed"
              ? {
                  at: now,
                  summary: summary || "Completed before import",
                  evidence: [],
                }
              : null,
          createdAt: old.createdAt,
          updatedAt: now,
          revision: 1,
          generation: 0,
        };
        const history = [
          "## Imported goal",
          old.originalText,
          objective,
          ...(old.agreement?.criteria ?? []),
          summary,
          ...evidence,
        ].join("\n\n");
        await manager.importGoal(goal, history, {
          providerId: old.providerId,
          modelId: old.modelId,
          knowledgeBaseIds: [],
          mcpServerIds: [],
        });
      }
    } finally {
      await session.close(ctx);
    }
    await writeFile(marker, "Imported " + new Date().toISOString() + "\n", {
      flag: "wx",
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
