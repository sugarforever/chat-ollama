import { test, expect } from "vitest";
import { goalModel } from "./fixtures/goal-model";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAgentSession } from "../src/lib/server/runtime/session";
import { hour, minute, nextCronFire } from "../src/lib/server/persistent-goals/time";
import type { ConversationSnapshot } from "../src/lib/contracts";

test("cron uses local wall time across DST", () => {
  const fire = (cron: string, after: string) =>
    new Date(nextCronFire(cron, "America/New_York", Date.parse(after))).toISOString();
  expect(fire("30 2 * * *", "2026-03-08T05:00Z")).toBe("2026-03-08T07:30:00.000Z");
  expect(fire("30 1 * * *", "2026-11-01T05:30Z")).toBe("2026-11-02T06:30:00.000Z");
  expect(() => fire("*/15 * * * *", "2026-01-01")).toThrow();
});

async function fixture(date: string) {
  const dir = await mkdtemp(join(tmpdir(), "goals-week-"));
  const monday = Date.parse(date + "T08:01:00Z");
  let now = monday;
  const timers = new Map<() => void, number>();
  const calls: (string | [string, object])[] = [];
  const model = await goalModel(calls);
  const { requests } = model;
  const open = () =>
    openAgentSession(
      "one",
      join(dir, "one.sqlite"),
      {
        baseUrl: model.endpoint.baseUrl,
        modelId: "fixture",
        apiKey: "test",
      },
      undefined,
      {
        now: () => now,
        setTimer(callback, delay) {
          timers.set(callback, now + delay);
          return () => timers.delete(callback);
        },
      },
    );
  let session = await open();
  async function restart() {
    await session.close();
    session = await open();
  }
  async function wait(ok: (s: ConversationSnapshot) => boolean) {
    for (let i = 0; i < 500; i++) {
      for (const [callback, at] of timers)
        if (at <= now) {
          timers.delete(callback);
          callback();
        }
      const s = await session.snapshot();
      if (ok(s)) return s;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw Error(
      JSON.stringify({
        timers: [...timers.values()],
        requests: requests.length,
        s: await session.snapshot(),
      }).slice(-2000),
    );
  }
  async function idle(count: number) {
    return wait((s) => requests.length >= count && s.status === "idle");
  }
  return {
    get session() {
      return session;
    },
    monday,
    calls,
    requests,
    wait,
    idle,
    restart,
    advance: (to: number) => {
      now = to;
    },
    async close() {
      await session.close();
      await model.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("one-time schedules respect busy chats, answer expiry and the unattended turn limit", async () => {
  const f = await fixture("2026-03-23");
  try {
    f.calls.push(
      ["schedule", { task: "Follow up", inMinutes: 10 }],
      ["ask_user", { question: "When?", expiresInHours: 1 }],
      "Expired",
    );
    await f.session.submit("setup", "Schedule a follow-up");
    await f.wait((s) => s.pending?.[0]?.kind === "question");
    f.advance(f.monday + 10 * minute);
    await f.wait(() => true);
    f.advance(f.monday + hour);
    const expired = await f.idle(3);
    expect(expired.entries.some((e) => e.content.includes('"expired":true'))).toBe(true);
    for (let i = 0; i < 12; i++) f.calls.push(["list_schedules", {}]);
    f.advance(f.monday + hour + 5 * minute);
    const end = await f.idle(15);
    expect(end.schedules).toEqual([]);
    expect(f.requests).toHaveLength(15);
  } finally {
    await f.close();
  }
});
test("approval expires without running and the same call in chat is interactive", async () => {
  const f = await fixture("2026-03-23");
  try {
    const call: [string, object] = ["bash", { command: "echo allowed-in-chat" }];
    f.calls.push(["schedule", { task: "Follow up", inMinutes: 1 }], "Scheduled", call, "Blocked");
    await f.session.submit("setup", "Schedule one follow-up");
    await f.idle(2);
    f.advance(f.monday + minute);
    await f.wait((s) => s.pending?.[0]?.kind === "approval");
    f.advance(f.monday + minute + 24 * hour);
    const expired = await f.idle(4);
    expect(expired.entries.some((e) => e.content.includes("Approval expired"))).toBe(true);
    f.calls.push(call, "Done");
    await f.session.submit("manual", "Run the command now");
    const result = await f.idle(6);
    expect(result.entries.some((e) => e.kind === "tool" && e.content.trim() === "allowed-in-chat")).toBe(
      true,
    );
  } finally {
    await f.close();
  }
});
test("pausing a parked heartbeat fences the gate and prevents future wakes", async () => {
  const f = await fixture("2026-03-23");
  try {
    f.calls.push(["set_goal", { title: "Review", outcome: "Book review" }], "Start", [
      "bash",
      { command: "echo should-not-run" },
    ]);
    await f.session.submit("draft", "/goal review");
    const goal = (await f.idle(2)).goals![0];
    await f.session.command(goal.id, {
      action: "start",
      expectedRevision: 1,
      requestId: "start",
    });
    const s = await f.wait((s) => s.pending?.[0]?.kind === "approval");
    const gate = s.pending![0];
    await f.session.command(goal.id, {
      action: "pause",
      expectedRevision: s.goals![0].revision,
      requestId: "pause",
    });
    await f.restart();
    f.advance(f.monday + 25 * hour);
    await expect(f.session.approve(gate.taskId, gate.key, true)).rejects.toMatchObject({
      code: "APPROVAL_CLOSED",
    });
    const paused = await f.idle(3);
    expect(paused.goals![0].status).toBe("paused");
    expect(f.requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});
test.each(["2026-03-16", "2026-03-23"])(
  "persistent goal week beginning %s",
  async (date) => {
    const f = await fixture(date);
    const { monday, requests, calls, wait, idle, restart } = f;
    let now = monday;
    try {
      f.advance(now);
      calls.push(
        [
          "set_goal",
          {
            title: "Review",
            outcome: "Book design review",
            nextCheck: new Date(now + hour).toISOString(),
          },
        ],
        ["schedule", { task: "Daily summary", cron: "0 18 * * *" }],
        "Click Start",
      );
      await f.session.submit("create", "/goal Book review and schedule daily summary", "Europe/Berlin");
      const draft = (await idle(3)).goals![0];
      expect(draft?.status).toBe("draft");
      const start = {
        requestId: "start",
        action: "start",
        expectedRevision: draft.revision,
      } as const;
      const goal = await f.session.command(draft.id, start);
      expect(await f.session.command(draft.id, start)).toEqual(goal);
      await expect(f.session.command(draft.id, { ...start, action: "pause" })).rejects.toMatchObject({
        code: "REQUEST_CONFLICT",
      });
      await expect(
        f.session.command(goal.id, {
          requestId: "stale",
          action: "pause",
          expectedRevision: 1,
        }),
      ).rejects.toMatchObject({ code: "GOAL_CONFLICT" });
      await restart();
      let expected = 3;
      let summaries = 0;
      async function summary(day: number) {
        // Berlin switches to summer time on the second fixture's Sunday.
        now = monday + (day * 24 + 9) * hour - minute - (day === 6 && date === "2026-03-23" ? hour : 0);
        f.advance(now);
        calls.push("Daily summary " + day);
        const snap = await idle(++expected);
        expect(snap.entries.at(-1)?.source).toBe("scheduled");
        summaries++;
      }
      for (let i = 1; i <= 28; i++) {
        if (i === 9) await summary(0);
        now = monday + i * hour;
        f.advance(now);
        const snap = await idle(++expected);
        expect(snap.entries.at(-1)?.quietCount).toBe(i <= 8 ? i : i - 8);
        expect(snap.goals![0].lastCheck?.note).toContain("no update");
        expect(JSON.stringify(requests.at(-1)!.messages)).not.toContain('"[quiet]"');
      }
      const current = async () => (await f.session.snapshot()).goals![0];
      const update = async (patch: object): Promise<[string, object]> => [
        "update_goal",
        { goalId: goal.id, revision: (await current()).revision + 1, ...patch },
      ];
      now = monday + 29 * hour;
      f.advance(now);
      calls.push(
        await update({
          lastCheckNote: "Alice replied",
          nextCheck: new Date(monday + 48 * hour).toISOString(),
        }),
        "Alice replied",
      );
      await idle((expected += 2));
      expect((await current()).lastCheck?.note).toBe("Alice replied");
      await summary(1);
      now = monday + 48 * hour;
      f.advance(now);
      calls.push(
        ["ask_user", { question: "When?" }],
        await update({
          lastCheckNote: "Tuesday",
          nextCheck: new Date(monday + 73 * hour).toISOString(),
        }),
        "[quiet]",
      );
      await wait((s) => s.pending?.[0]?.kind === "question");
      await restart();
      now += 150 * minute;
      f.advance(now);
      await f.session.submit("answer", "Tuesday");
      await f.session.submit("answer", "Tuesday");
      const answered = await idle((expected += 3));
      expect(answered.entries.some((e) => e.toolName === "ask_user" && e.content.includes("Tuesday"))).toBe(
        true,
      );
      expect(JSON.stringify(requests.at(-1)!.messages)).toContain("Tuesday");
      await summary(2);
      expect(JSON.stringify(requests.at(-1)!.messages)).toContain("Tuesday");
      now = monday + 73 * hour;
      f.advance(now);
      calls.push(
        ["bash", { command: "echo approved" }],
        await update({
          status: "completed",
          resolution: {
            summary: "Review booked",
            evidence: ["Calendar confirmation"],
          },
        }),
        "Booked",
      );
      const parked = await wait((s) => s.pending?.[0]?.kind === "approval");
      await restart();
      const approval = (await f.session.snapshot()).pending![0];
      expect(approval).toEqual(parked.pending![0]);
      now += 20 * minute;
      f.advance(now);
      await expect(f.session.approve(approval.taskId, "wrong", true)).rejects.toMatchObject({
        code: "APPROVAL_CLOSED",
      });
      await f.session.approve(approval.taskId, approval.key, true);
      const done = await idle((expected += 3));
      expect(done.entries.some((e) => e.kind === "tool" && e.content.includes("approved"))).toBe(true);
      expect((await current()).status).toBe("completed");
      for (let day = 3; day < 7; day++) await summary(day);
      expect(summaries).toBe(7);
      expect(requests.length).toBe(46);
      expect(calls).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  30000,
);

test("reservations are global, durable and idempotent until local midnight", async () => {
  const { openCatalogue } = await import("../src/lib/server/db");
  const dir = await mkdtemp(join(tmpdir(), "goal-budget-"));
  const file = join(dir, "catalogue.sqlite");
  let db = openCatalogue(file);
  try {
    db.goals.setLimit(2);
    const now = Date.now();
    expect(db.goals.reserve("one", "one:1", now)).toBeNull();
    expect(db.goals.reserve("one", "one:1", now)).toBeNull();
    db.close();
    db = openCatalogue(file);
    expect(db.goals.reserve("two", "two:1", now)).toBeNull();
    const midnight = db.goals.reserve("one", "one:2", now);
    expect(midnight).toBeGreaterThan(now);
    expect(db.goals.reserve("one", "one:2", midnight!)).toBeNull();
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
