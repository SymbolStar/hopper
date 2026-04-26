import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";

import { initDb, migrate } from "../src/db.js";

const dbs: Database.Database[] = [];

function setupDb(path = ":memory:"): Database.Database {
  const db = initDb(path);
  dbs.push(db);
  return db;
}

afterEach(() => {
  while (dbs.length > 0) {
    const db = dbs.pop();
    db?.close();
  }
});

describe("db", () => {
  it("initDb creates a valid database", () => {
    const db = setupDb();
    const row = db.prepare("SELECT 1 AS ok").get() as { ok: number };
    expect(row.ok).toBe(1);
  });

  it("migrate is idempotent", () => {
    const db = setupDb();
    expect(() => migrate(db)).not.toThrow();
    expect(() => migrate(db)).not.toThrow();
  });

  it("all 6 tables exist after migrate", () => {
    const db = setupDb();
    migrate(db);

    const rows = db
      .prepare(
        `SELECT name
         FROM sqlite_master
         WHERE type = 'table'
           AND name IN ('projects', 'tasks', 'task_dependencies', 'evidence', 'events', 'agents')`
      )
      .all() as Array<{ name: string }>;

    expect(rows.map((r) => r.name).sort()).toEqual([
      "agents",
      "events",
      "evidence",
      "projects",
      "task_dependencies",
      "tasks"
    ]);
  });

  it("WAL mode is enabled", () => {
    const tmpPath = path.join(os.tmpdir(), `task-pool-wal-${Date.now()}-${Math.random()}.db`);
    const db = setupDb(tmpPath);
    const mode = db.pragma("journal_mode", { simple: true }) as string;
    expect(mode.toLowerCase()).toBe("wal");
    db.close();
    fs.rmSync(tmpPath, { force: true });
    const index = dbs.indexOf(db);
    if (index >= 0) {
      dbs.splice(index, 1);
    }
  });
});
