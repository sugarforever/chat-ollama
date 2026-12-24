import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { goalApp } from "./fixtures/goal-app";
import { goalModel } from "./fixtures/goal-model";
beforeAll(() => execFileSync("pnpm", ["build"], { stdio: "pipe" }), 120000);

test("chat drafts a goal, host commands are fenced and approval is scoped", async () => {
  const model = await goalModel();
  const app = await goalApp(model.endpoint.baseUrl);
  try {
    const { id } = await (
      await app.request("/api/conversations", {
        providerId: "legacy",
        modelId: "fixture",
        knowledgeBaseIds: [],
        mcpServerIds: [],
      })
    ).json();
    const path = "/api/conversations/" + id;
    const snapshot = async () => await (await app.request(path)).json();
    expect(
      (
        await app.request(path + "/messages", {
          content: "/goal Book review",
          requestId: "draft",
          timezone: "Europe/Berlin",
        })
      ).status,
    ).toBe(202);
    await expect.poll(async () => (await snapshot()).status).toBe("idle");
    const goal = (await snapshot()).goals[0];
    expect(goal).toMatchObject({ status: "draft", timezone: "Europe/Berlin" });
    const command = "/api/goals/" + goal.id + "/commands";
    const start = { requestId: "start", expectedRevision: 1, action: "start" };
    expect(
      (
        await fetch(app.origin + command, {
          method: "POST",
          headers: {
            origin: "https://untrusted.example",
            "content-type": "application/json",
          },
          body: JSON.stringify(start),
        })
      ).status,
    ).toBe(403);
    expect((await app.request(command, start)).status).toBe(200);
    expect((await app.request(command, start)).status).toBe(200);
    expect((await app.request(command, { ...start, action: "pause" })).status).toBe(409);
    expect((await app.request(command, { ...start, requestId: "stale" })).status).toBe(409);
    expect((await app.request(command, { action: "pause" })).status).toBe(400);
    expect(
      (
        await app.request(command, {
          action: "check",
          expectedRevision: 2,
          requestId: "check",
        })
      ).status,
    ).toBe(200);
    await expect.poll(async () => (await snapshot()).pending?.[0]?.kind).toBe("question");
    const question = (await snapshot()).pending[0];
    expect(
      (
        await app.request(path + "/answers", {
          taskId: question.taskId,
          text: "/goal Book review",
          requestId: "draft",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await app.request(path + "/answers", {
          taskId: question.taskId,
          text: "Tuesday",
          requestId: "yes",
        })
      ).status,
    ).toBe(200);
    await expect.poll(async () => (await snapshot()).pending?.[0]?.kind).toBe("approval");
    const approval = (await snapshot()).pending[0];
    expect((await (await app.request("/api/goals")).json())[0].attention).toBe("approval");
    const sidebar = async () => await (await app.request("/api/goals?sidebar")).json();
    expect((await sidebar()).activity[id].attention).toBe("approval");
    const denial = { taskId: approval.taskId, key: approval.key, allow: false };
    expect((await app.request(path + "/approvals", denial)).status).toBe(204);
    await expect.poll(async () => (await snapshot()).status).toBe("idle");
    expect(
      (await snapshot()).entries.some((e: { content: string }) => e.content.includes("User declined")),
    ).toBe(true);
    expect((await app.request(path + "/approvals", denial)).status).toBe(409);
    expect((await sidebar()).activity[id].lastReport).toBeGreaterThan(0);
    expect((await app.request("/api/settings/goals", { limit: 0 })).status).toBe(200);
    expect(
      (
        await app.request(command, {
          action: "check",
          expectedRevision: (await snapshot()).goals[0].revision,
          requestId: "check2",
        })
      ).status,
    ).toBe(200);
    await expect.poll(async () => (await snapshot()).goalError).toBe("Daily limit reached");
    expect(model.requests).toHaveLength(5);
  } finally {
    await app.close();
    await model.close();
  }
});
