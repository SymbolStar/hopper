#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";

import { initDb, migrate } from "./db.js";

type CliCommand = "init" | "tail";

type CliOptions = {
  dbPath: string;
  limit: number;
};

const DEFAULT_DB_PATH = "~/.openclaw/state/task-pool.db";

function expandHome(p: string): string {
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

function parseArgs(argv: string[]): { command: CliCommand; options: CliOptions } {
  const [, , commandRaw, ...rest] = argv;

  if (commandRaw !== "init" && commandRaw !== "tail") {
    throw new Error("Usage: task-pool <init|tail> [--db path] [--limit N]");
  }

  let dbPath = DEFAULT_DB_PATH;
  let limit = 20;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];

    if (arg === "--db") {
      const value = rest[i + 1];
      if (!value) {
        throw new Error("Missing value for --db");
      }
      dbPath = value;
      i += 1;
      continue;
    }

    if (arg === "--limit") {
      const value = rest[i + 1];
      if (!value) {
        throw new Error("Missing value for --limit");
      }
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("--limit must be a positive integer");
      }
      limit = parsed;
      i += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return {
    command: commandRaw,
    options: {
      dbPath: expandHome(dbPath),
      limit
    }
  };
}

function color(text: string, code: string, enabled: boolean): string {
  return enabled ? `\u001b[${code}m${text}\u001b[0m` : text;
}

function summarizeChanges(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Array<{ field?: string; before?: unknown; after?: unknown }>;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return "(no changes)";
    }
    return parsed
      .map((change) => {
        if (!change || typeof change.field !== "string") {
          return "change";
        }
        return `${change.field}`;
      })
      .join(", ");
  } catch {
    return raw;
  }
}

function runInit(dbPath: string): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = initDb(dbPath);
  try {
    migrate(db);
  } finally {
    db.close();
  }
  process.stdout.write(`Database initialized at ${dbPath}\n`);
}

function runTail(dbPath: string, limit: number): void {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });

  try {
    const rows = db
      .prepare(
        `SELECT timestamp, agent, action, task_id, changes
         FROM events
         ORDER BY timestamp DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      timestamp: string;
      agent: string;
      action: string;
      task_id: string;
      changes: string;
    }>;

    const isTty = Boolean(process.stdout.isTTY);

    for (const row of rows) {
      const timestamp = color(`[${row.timestamp}]`, "90", isTty);
      const agent = color(row.agent, "36", isTty);
      const action = color(row.action, "32", isTty);
      const taskId = color(row.task_id, "35", isTty);
      const changes = summarizeChanges(row.changes);

      process.stdout.write(`${timestamp} ${agent} ${action} ${taskId}: ${changes}\n`);
    }
  } finally {
    db.close();
  }
}

export function runCli(argv = process.argv): void {
  const { command, options } = parseArgs(argv);

  if (command === "init") {
    runInit(options.dbPath);
    return;
  }

  runTail(options.dbPath, options.limit);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    runCli(process.argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
