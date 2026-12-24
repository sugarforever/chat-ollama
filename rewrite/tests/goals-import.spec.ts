import { test, expect } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, readFile, unlink } from "node:fs/promises";
import { createSession } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { GoalIndex, Goals, Artifacts } from "../src/lib/server/goals/documents";
import { createSessionManager } from "../src/lib/server/runtime/manager";
import { importGoals } from "../src/lib/server/persistent-goals/import";

test("v1 migration is offline, repeatable and never activates old work", async () => {
  const directory = await mkdtemp(join(tmpdir(), "import-goal-"));
  const file = join(directory, "goals.sqlite");
  const db = createSession(await openNodeSqliteStorage(file));
  await db.commit(async (tx) => {
    const index = await tx.doc(GoalIndex);
    for (const lifecycle of ["active", "completed", "cancelled"] as const) {
      const id = lifecycle;
      index.ids.push(id);
      const s = await tx.doc(Goals, id, null);
      s.goal = {
        id,
        lifecycle,
        originalText: "Book review",
        modelId: "fixture",
        providerId: "legacy",
        deadlineAt: null,
        createdAt: 1,
        agreement: null,
      };
      s.artifacts = 1;
      (await tx.doc(Artifacts, id + ":artifact:1", null)).value = {
        goalId: id,
        content: "Saved work",
      };
    }
  }, ctx);
  await db.close(ctx);
  const bytes = await readFile(file);
  const manager = createSessionManager({
    directory: join(directory, "sessions"),
    endpoint: { baseUrl: "http://127.0.0.1:1", apiKey: "", modelId: "fixture" },
  });
  try {
    await importGoals(directory, manager);
    await unlink(join(directory, "goals.v1-imported"));
    await importGoals(directory, manager);
    expect((await manager.listGoals()).map((g) => g.status).sort()).toEqual(["completed", "paused"]);
    const s = await (await manager.getSession("goal-active")).snapshot();
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0].content).toContain("Saved work");
    expect(bytes.equals(await readFile(file))).toBe(true);
  } finally {
    await manager.close();
    await rm(directory, { force: true, recursive: true });
  }
});
