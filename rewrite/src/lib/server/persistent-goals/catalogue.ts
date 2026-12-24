import type { DatabaseSync } from "node:sqlite";
import type { Goal, GoalSummary } from "../../persistent-goals";
import { budgetDay, hour } from "./time";

export function goalCatalogue(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS persistent_goals (
      id TEXT PRIMARY KEY, conversationId TEXT NOT NULL, title TEXT NOT NULL,
      status TEXT NOT NULL, nextCheck INTEGER, updatedAt INTEGER NOT NULL, attention TEXT
    );
    CREATE INDEX IF NOT EXISTS goals_conversation ON persistent_goals(conversationId);

    CREATE TABLE IF NOT EXISTS unattended_runs (
      requestId TEXT PRIMARY KEY, day TEXT NOT NULL, conversationId TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS unattended_day ON unattended_runs(day);
    CREATE TABLE IF NOT EXISTS goal_settings (id INTEGER PRIMARY KEY CHECK(id=1), daily INTEGER NOT NULL);
    INSERT OR IGNORE INTO goal_settings VALUES (1,48);
  `);
  // Rebuilt from each session on open, including chats with schedules only.
  const activity = new Map<string, { attention: GoalSummary["attention"]; lastReport: number | null }>();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  function transaction<T>(change: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    activity: () => Object.fromEntries(activity),
    list: () =>
      db
        .prepare("SELECT * FROM persistent_goals WHERE status!='deleted' ORDER BY updatedAt DESC")
        .all() as GoalSummary[],
    owner(id: string) {
      // A retry of Delete still needs to reach the durable command receipt.
      return db.prepare("SELECT conversationId FROM persistent_goals WHERE id=?").get(id)?.conversationId as
        string | undefined;
    },
    count: () =>
      Number(
        db
          .prepare(
            "SELECT count(*) AS n FROM persistent_goals WHERE status NOT IN ('completed','abandoned','deleted')",
          )
          .get()!.n,
      ),
    failure(id: string) {
      activity.set(id, { attention: "error", lastReport: null });
      db.prepare("UPDATE persistent_goals SET attention='error' WHERE conversationId=?").run(id);
    },
    sync(id: string, goals: Goal[], attention: GoalSummary["attention"], lastReport: number | null) {
      if (attention || lastReport) activity.set(id, { attention, lastReport });
      else activity.delete(id);
      transaction(() => {
        db.prepare(
          "UPDATE persistent_goals SET status='deleted',title='',attention=NULL,nextCheck=NULL WHERE conversationId=? AND status!='deleted'",
        ).run(id);
        const insert = db.prepare("INSERT OR REPLACE INTO persistent_goals VALUES(?,?,?,?,?,?,?)");
        for (const g of goals) {
          insert.run(
            g.id,
            id,
            g.title,
            g.status,
            g.status === "active"
              ? (g.nextCheck ?? (g.lastCheck ? g.lastCheck.at + hour : g.updatedAt))
              : null,
            g.updatedAt,
            attention,
          );
        }
      });
    },
    limit: () => Number(db.prepare("SELECT daily FROM goal_settings").get()!.daily),
    setLimit(limit: number) {
      if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid daily limit");
      db.prepare("UPDATE goal_settings SET daily=?").run(limit);
    },
    reserve(id: string, requestId: string, now: number) {
      const { day, midnight } = budgetDay(now, zone);
      return transaction(() => {
        if (db.prepare("SELECT 1 FROM unattended_runs WHERE requestId=?").get(requestId)) return null;
        if (
          Number(db.prepare("SELECT count(*) AS n FROM unattended_runs WHERE day=?").get(day)!.n) >=
          this.limit()
        )
          return midnight;
        db.prepare("INSERT INTO unattended_runs VALUES(?,?,?)").run(requestId, day, id);
        return null;
      });
    },
  };
}
export type GoalCatalogue = ReturnType<typeof goalCatalogue>;
