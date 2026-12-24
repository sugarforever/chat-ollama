import { goalCatalogue } from "../persistent-goals/catalogue";
import { DatabaseSync } from "node:sqlite";
import type { ConversationConfig } from "../../contracts";
import { migrate } from "./migrations";

export function openCatalogue(file: string) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
  migrate(db);

  function list() {
    const rows = db
      .prepare("SELECT * FROM conversations ORDER BY created_at, id")
      .all() as {
      id: string;
      config: string;
      created_at: string;
      ready: number;
      title: string | null;
    }[];
    return rows.map((row) => ({
      id: row.id,
      config: JSON.parse(row.config) as ConversationConfig,
      createdAt: row.created_at,
      ready: Boolean(row.ready),
      title: row.title ?? undefined,
    }));
  }
  return {
    list,
    goals: goalCatalogue(db),
    get(id: string) {
      // Selection reads occur on every public snapshot; avoid scanning the catalogue.
      const row = db
        .prepare("SELECT * FROM conversations WHERE id=?")
        .get(id) as
        | {
            id: string;
            config: string;
            created_at: string;
            ready: number;
            title: string | null;
          }
        | undefined;
      return row
        ? {
            id: row.id,
            config: JSON.parse(row.config) as ConversationConfig,
            createdAt: row.created_at,
            ready: Boolean(row.ready),
            title: row.title ?? undefined,
          }
        : undefined;
    },
    insert(id: string, config: ConversationConfig) {
      db.prepare(
        "INSERT INTO conversations(id,config,created_at) VALUES(?,?,?)",
      ).run(id, JSON.stringify(config), new Date().toISOString());
    },
    configure(id: string, config: ConversationConfig) {
      db.prepare("UPDATE conversations SET config=? WHERE id=?").run(
        JSON.stringify(config),
        id,
      );
    },
    setTitle(id: string, title: string) {
      db.prepare("UPDATE conversations SET title=? WHERE id=? AND title IS NULL")
        .run(title, id);
    },
    ready(id: string) {
      db.prepare("UPDATE conversations SET ready=1 WHERE id=?").run(id);
    },
    close() {
      db.close();
    },
  };
}
