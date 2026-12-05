import type { DatabaseSync } from 'node:sqlite';
export function migrate(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY, config TEXT NOT NULL,
    created_at TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0, title TEXT
  )`);
  const columns = db.prepare("PRAGMA table_info(conversations)").all();
  if (!columns.some((column) => column.name === "title"))
    db.exec("ALTER TABLE conversations ADD COLUMN title TEXT");
}
