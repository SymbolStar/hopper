import { nanoid } from "nanoid";
import type Database from "better-sqlite3";

import type { FieldChange, Task } from "../types.js";

type NextInput = {
  project: string;
  count?: number;
  claim?: boolean;
  claim_ttl_minutes?: number;
};

type Result =
  | {
      tasks: Task[];
      your_claims: Task[];
    }
  | {
      error: {
        code: "PROJECT_NOT_FOUND";
        message: string;
      };
    };

type TaskRow = Omit<Task, "tags" | "properties"> & {
  tags: string;
  properties: string;
};

function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) {
    return {};
  }
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function rowToTask(row: TaskRow): Task {
  return {
    ...row,
    tags: parseJsonArray(row.tags),
    properties: parseJsonObject(row.properties)
  };
}

export async function taskPoolNext(input: unknown, db: Database.Database, agent: string): Promise<Result> {
  const args = (input ?? {}) as NextInput;

  if (typeof args.project !== "string" || args.project.trim() === "") {
    return {
      error: {
        code: "PROJECT_NOT_FOUND",
        message: "project is required"
      }
    };
  }

  const projectName = args.project.trim();
  const project = db.prepare("SELECT id FROM projects WHERE name = ?").get(projectName) as
    | { id: string }
    | undefined;

  if (!project) {
    return {
      error: {
        code: "PROJECT_NOT_FOUND",
        message: `project '${projectName}' not found`
      }
    };
  }

  const count = Math.min(Math.max(args.count ?? 1, 1), 50);
  const claim = args.claim ?? true;
  const claimTtlMinutes = Math.max(args.claim_ttl_minutes ?? 60, 1);
  const now = new Date().toISOString();
  const ttlCutoff = new Date(Date.now() - claimTtlMinutes * 60_000).toISOString();
  const currentAgent = agent.trim() || "unknown-agent";

  const selectedTasks = db
    .prepare(
      `SELECT *
       FROM tasks
       WHERE project_id = ?
         AND status = 'todo'
         AND (claimed_by IS NULL OR claimed_at IS NULL OR claimed_at < ?)
       ORDER BY
         CASE priority
           WHEN 'critical' THEN 4
           WHEN 'high' THEN 3
           WHEN 'medium' THEN 2
           ELSE 1
         END DESC,
         updated_at ASC
       LIMIT ?`
    )
    .all(project.id, ttlCutoff, count) as TaskRow[];

  const claimedTasks: Task[] = [];
  const updateClaimStmt = db.prepare(
    `UPDATE tasks
     SET claimed_by = ?,
         claimed_at = ?,
         status = 'claimed',
         rev = rev + 1,
         updated_at = ?
     WHERE id = ? AND rev = ?`
  );
  const claimedTaskStmt = db.prepare("SELECT * FROM tasks WHERE id = ?");
  const insertEventStmt = db.prepare(
    `INSERT INTO events (id, task_id, agent, action, changes, decision_context, timestamp)
     VALUES (?, ?, ?, 'claim', ?, NULL, ?)`
  );

  if (claim) {
    let attempts = 0;

    for (const candidate of selectedTasks) {
      if (attempts >= 3 || claimedTasks.length >= count) {
        break;
      }
      attempts += 1;

      const claimResult = updateClaimStmt.run(currentAgent, now, now, candidate.id, candidate.rev);
      if (claimResult.changes === 0) {
        continue;
      }

      const changes: FieldChange[] = [
        { field: "status", before: candidate.status, after: "claimed" },
        { field: "claimed_by", before: candidate.claimed_by ?? null, after: currentAgent },
        { field: "claimed_at", before: candidate.claimed_at ?? null, after: now }
      ];

      insertEventStmt.run(nanoid(), candidate.id, currentAgent, JSON.stringify(changes), now);

      const claimedRow = claimedTaskStmt.get(candidate.id) as TaskRow;
      claimedTasks.push(rowToTask(claimedRow));
    }
  }

  const yourClaimRows = db
    .prepare(
      `SELECT *
       FROM tasks
       WHERE claimed_by = ?
         AND status IN ('claimed', 'doing', 'waiting')
       ORDER BY updated_at ASC`
    )
    .all(currentAgent) as TaskRow[];

  return {
    tasks: claim ? claimedTasks : selectedTasks.map(rowToTask),
    your_claims: yourClaimRows.map(rowToTask)
  };
}
