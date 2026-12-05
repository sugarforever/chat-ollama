import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, expect, test } from "vitest";
import { execFileSync, fork } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openCatalogue } from "../src/lib/server/db";
import { modelServer } from "./fixtures/model-server";
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(() => execFileSync("pnpm", ["build"], { stdio: "pipe" }), 120000);
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn();
  cleanups.length = 0;
});
async function until<T>(
  read: () => T | Promise<T>,
  check: (value: T) => boolean,
) {
  for (let i = 0; i < 400; i++) {
    const value = await read();
    if (check(value)) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Condition not reached");
}
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "chat-api-"));
  cleanups.push(() => rm(directory, { force: true, recursive: true }));
  const model = await modelServer();
  cleanups.push(() => model.close());
  async function start() {
    const proc = fork("tests/fixtures/http-child.ts", [], {
      execArgv: ["--import", "tsx"],
      env: {
        ...process.env,
        DATA_DIR: directory,
        CHAT_BASE_URL: model.baseUrl,
        CHAT_MODEL_ID: "fixture",
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "";
    proc.stderr?.on("data", (x) => (stderr += x));
    const port = await new Promise<number>((resolve, reject) => {
      proc.once("message", (m: any) => resolve(m.port));
      proc.once("exit", () => reject(new Error(stderr)));
    });
    cleanups.push(async () => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGKILL");
        await new Promise((r) => proc.once("exit", r));
      }
    });
    const origin = `http://127.0.0.1:${port}`;
    const cookie = "";
    const url = origin + "/api/conversations";
    const request = (path = "", body?: unknown) =>
      fetch(
        url + path,
        body === undefined
          ? { headers: { cookie } }
          : {
              method: "POST",
              headers: { "content-type": "application/json", cookie, origin },
              body: JSON.stringify(body),
            },
      );
    return {
      proc,
      url,
      cookie,
      request,
      async create() {
        const res = await request("", {
          modelId: "fixture",
          knowledgeBaseIds: [],
          mcpServerIds: [],
        });
        expect(res.status).toBe(201);
        return (await res.json()).id as string;
      },
    };
  }
  return { directory, model, start };
}
test("the web folder picker lists only directories, including symlinks to folders", async () => {
  const { directory, start } = await setup();
  const app = await start();
  const project = join(directory, "my project");
  await mkdir(project);
  await symlink(project, join(directory, "alias"), "dir");
  await writeFile(join(directory, "notes.txt"), "secret");
  const path = await realpath(directory);
  const url = new URL("/api/working-directories", app.url);
  const home = await fetch(url);
  expect(home.status).toBe(200);
  expect((await home.json()).path).toEqual(expect.any(String));
  url.searchParams.set("path", directory);
  const listing = await fetch(url);
  expect(listing.status).toBe(200);
  const result = await listing.json();
  expect(result.path).toBe(path);
  expect(result.parentPath).toBe(dirname(path));
  expect(result.folders).toEqual(expect.arrayContaining([
    { name: "my project", path: join(path, "my project") },
    { name: "alias", path: join(path, "alias") },
  ]));
  expect(result.folders).not.toContainEqual(expect.objectContaining({ name: "notes.txt" }));
  url.searchParams.set("path", join(directory, "notes.txt"));
  expect((await fetch(url)).status).toBe(400);
});

test("conversation title comes from the first user request and is backfilled on restart", async () => {
  const { directory, model, start } = await setup();
  const app = await start();
  const id = await app.create();
  const list = async (server: typeof app) => (await (await server.request()).json())[0];
  expect((await list(app)).title).toBeUndefined();
  expect((await app.request(`/${id}/messages`, {
    requestId: "title-1",
    content: "你好！\n\n## 请帮我修复登录后的跳转问题\n\n这里是复现步骤。",
  })).status).toBe(202);
  await until(() => list(app), (row) => row.title === "修复登录后的跳转问题");
  expect((await (await app.request(`/${id}`)).json()).title).toBe("修复登录后的跳转问题");
  expect((await app.request(`/${id}/messages`, {
    requestId: "title-2", content: "再看看保存设置的逻辑",
  })).status).toBe(202);
  model.release();
  expect((await list(app)).title).toBe("修复登录后的跳转问题");

  app.proc.kill("SIGKILL");
  await new Promise((resolve) => app.proc.once("exit", resolve));
  const reopened = await start();
  expect((await list(reopened)).title).toBe("修复登录后的跳转问题");
  reopened.proc.kill("SIGKILL");
  await new Promise((resolve) => reopened.proc.once("exit", resolve));
  const catalogue = new DatabaseSync(join(directory, "sessions", "catalogue.sqlite"));
  catalogue.exec("ALTER TABLE conversations DROP COLUMN title");
  catalogue.close();
  const upgraded = await start();
  expect((await list(upgraded)).title).toBe("修复登录后的跳转问题");
});

test("HTTP creation validates and persists a chosen server working directory", async () => {
  const { directory, start } = await setup();
  const app = await start();
  const config = { modelId: "fixture", knowledgeBaseIds: [], mcpServerIds: [] };
  const existing = join(directory, "project");
  const file = join(directory, "file.txt");
  await mkdir(existing);
  await writeFile(file, "");
  for (const workingDirectory of [123, "", "relative", file, join(directory, "missing")]) {
    const response = await app.request("", { ...config, workingDirectory });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_WORKING_DIRECTORY");
  }
  expect(await (await app.request()).json()).toEqual([]);
  const created = await app.request("", { ...config, workingDirectory: existing });
  expect(created.status).toBe(201);
  const { id } = await created.json();
  expect(await (await app.request()).json()).toMatchObject([
    { id, config: { workingDirectory: await realpath(existing) } },
  ]);
  expect(await readdir(join(directory, "sessions"))).toEqual(
    expect.arrayContaining(["catalogue.sqlite", `${id}.sqlite`]),
  );
  expect(await readdir(existing)).toEqual([]);
});

// Catches ignoring request content on retry, non-atomic busy admission, and metadata lost after admission.
test("HTTP admission deduplicates, rejects conflicts, queues concurrent distinct requests, and survives SIGKILL", async () => {
  const { model, start } = await setup();
  const app = await start();
  const id = await app.create();
  const responses = await Promise.all(
    ["first", "second"].map((requestId) =>
      app.request(`/${id}/messages`, { requestId, content: requestId }),
    ),
  );
  expect(responses.map((x) => x.status).sort()).toEqual([202, 202]);
  const accepted = responses.findIndex((x) => x.status === 202);
  const requestId = ["first", "second"][accepted];
  const admission = await responses[accepted].json();
  const retries = await Promise.all([
    app.request(`/${id}/messages`, { requestId, content: requestId }),
    app.request(`/${id}/messages`, { requestId, content: requestId }),
  ]);
  for (const retry of retries) {
    expect(retry.status).toBe(202);
    expect(await retry.json()).toEqual(admission);
  }
  const conflict = await app.request(`/${id}/messages`, {
    requestId,
    content: "changed",
  });
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).error.code).toBe("REQUEST_CONFLICT");
  await until(
    () => model.requests.length,
    (n) => n === 1,
  );
  const pending = await until(async () => (await app.request(`/${id}`)).json(), x => x.queue?.length === 1);
  const queuedId = pending.queue[0].id;
  expect((await app.request(`/${id}/messages/${queuedId}/steer`, {})).status).toBe(200);
  expect((await app.request(`/${id}/messages/${queuedId}/steer`, {})).status).toBe(200);
  expect((await app.request(`/${id}/messages/unknown/steer`, {})).status).toBe(409);
  app.proc.kill("SIGKILL");
  await new Promise((r) => app.proc.once("exit", r));
  const restarted = await start();
  const retried = await restarted.request(`/${id}/messages`, {
    requestId,
    content: requestId,
  });
  expect(retried.status).toBe(202);
  expect(await retried.json()).toEqual(admission);
  expect(
    (await (await restarted.request()).json()).map((x: any) => x.id),
  ).toContain(id);
  model.release();
  const done = await until(
    async () => (await restarted.request(`/${id}`)).json(),
    (x) =>
      x.status === "idle" &&
      x.entries.some((e: any) => e.content === "Recovered answer"),
  );
  expect(done.entries.filter((e: any) => e.kind === "user")).toHaveLength(2);
  expect(model.requests.length).toBeLessThanOrEqual(3);
  const finalRetry = await restarted.request(`/${id}/messages`, {
    requestId,
    content: requestId,
  });
  expect(await finalRetry.json()).toEqual(admission);
  const conflictAfterRestart = await restarted.request(`/${id}/messages`, {
    requestId,
    content: "changed after restart",
  });
  expect(conflictAfterRestart.status).toBe(409);
  const requestCount = model.requests.length;
  restarted.proc.kill("SIGKILL");
  await new Promise((r) => restarted.proc.once("exit", r));
  const completedRestart = await start();
  const recovered = await (await completedRestart.request(`/${id}`)).json();
  expect(recovered.entries).toEqual(done.entries);
  expect(recovered.status).toBe("idle");
  expect(model.requests).toHaveLength(requestCount);
});
// Catches observer-disconnect cancellation and missed terminal state on Last-Event-ID reconnect.
test("SSE immediately resnapshots, disconnect leaves work running and reconnect sees completion", async () => {
  const { model, start } = await setup();
  const app = await start();
  const id = await app.create();
  const controller = new AbortController();
  const events = await fetch(`${app.url}/${id}/events`, {
    signal: controller.signal,
    headers: { cookie: app.cookie },
  });
  expect(events.headers.get("content-type")).toContain("text/event-stream");
  const reader = events.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(first).toContain('"type":"snapshot"');
  expect(first).toContain('"status":"idle"');
  expect(
    (
      await app.request(`/${id}/messages`, {
        requestId: "sse",
        content: "Continue",
      })
    ).status,
  ).toBe(202);
  await until(
    () => model.requests.length,
    (n) => n === 1,
  );
  controller.abort();
  model.release();
  await until(
    async () => (await app.request(`/${id}`)).json(),
    (x) =>
      x.status === "idle" &&
      x.entries.some((e: any) => e.content === "Recovered answer"),
  );
  const reconnect = new AbortController();
  const res = await fetch(`${app.url}/${id}/events`, {
    headers: { "last-event-id": "999999", cookie: app.cookie },
    signal: reconnect.signal,
  });
  const final = new TextDecoder().decode(
    (await res.body!.getReader().read()).value,
  );
  reconnect.abort();
  expect(final).toContain("Recovered answer");
  expect(final).toContain('"status":"idle"');
});
// Catches unhandled repeated abort and accidental creation of unknown or malformed session paths.
test("Stop is repeatable and invalid or unknown IDs never create sessions", async () => {
  const { directory, model, start } = await setup();
  const app = await start();
  const id = await app.create();
  await app.request(`/${id}/messages`, { requestId: "stop", content: "Wait" });
  await until(
    () => model.requests.length,
    (n) => n === 1,
  );
  const stops = await Promise.all([
    app.request(`/${id}/stop`, {}),
    app.request(`/${id}/stop`, {}),
  ]);
  expect(stops.every((x) => x.status === 202)).toBe(true);
  await until(
    async () => (await app.request(`/${id}`)).json(),
    (x) => x.status === "idle",
  );
  const before = await readdir(join(directory, "sessions"));
  for (const path of [
    "/unknown",
    "/unknown/events",
    "/unknown/messages",
    "/bad%2Fid",
  ]) {
    const res = await app.request(
      path,
      path.endsWith("messages") ? { requestId: "x", content: "x" } : undefined,
    );
    expect([400, 404]).toContain(res.status);
    expect((await res.json()).error.code).toBeDefined();
  }
  expect(await readdir(join(directory, "sessions"))).toEqual(before);
});

// Recreates the durable creation intent left by a crash before a pi session file exists.
test("startup completes interrupted catalogue creation with its saved config", async () => {
  const { directory, model, start } = await setup();
  await mkdir(join(directory, "sessions"));
  const catalogue = openCatalogue(
    join(directory, "sessions", "catalogue.sqlite"),
  );
  const settings = new DatabaseSync(join(directory, "app.sqlite"));
  settings.exec(
    "CREATE TABLE settings(kind TEXT PRIMARY KEY,value TEXT NOT NULL)",
  );
  settings
    .prepare("INSERT INTO settings VALUES(?,?)")
    .run(
      "mcp",
      JSON.stringify([
        {
          id: "server-one",
          transport: "stdio",
          command: process.execPath,
          args: [
            "--import",
            "tsx",
            new URL("./fixtures/mcp-server.ts", import.meta.url).pathname,
          ],
        },
      ]),
    );
  settings.close();
  catalogue.insert("creation-interrupted", {
    modelId: "fixture",
    knowledgeBaseIds: ["collection-one"],
    mcpServerIds: ["server-one"],
  });
  catalogue.close();
  const app = await start();
  const list = await (await app.request()).json();
  expect(list).toEqual([
    expect.objectContaining({
      id: "creation-interrupted",
      config: {
        providerId: "legacy",
        modelId: "fixture",
        knowledgeBaseIds: ["collection-one"],
        mcpServerIds: ["server-one"],
      },
    }),
  ]);
  expect((await app.request("/creation-interrupted")).status).toBe(200);
  expect(await readdir(join(directory, "sessions"))).toContain(
    "creation-interrupted.sqlite",
  );
  // The migration persists the original selection before a new default is saved.
  const origin = new URL(app.url).origin;
  expect((await fetch(origin + "/api/settings", {
    method: "POST", headers: { cookie: app.cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ providers: [
      { id: "legacy", name: "Imported", baseUrl: model.baseUrl, modelId: "fixture" },
      { id: "next", name: "Next default", baseUrl: "http://127.0.0.1:1/v1", modelId: "other" },
    ], defaultProviderId: "next" }),
  })).status).toBe(200);
  expect((await (await app.request("/creation-interrupted")).json()).selection).toEqual({ providerId: "legacy", modelId: "fixture" });
  const db = openCatalogue(join(directory, "sessions", "catalogue.sqlite"));
  expect(db.get("creation-interrupted")!.config.providerId).toBe("legacy");
  db.close();
});
