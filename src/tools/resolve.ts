import { nanoid } from "nanoid";
import type Database from "better-sqlite3";

import type { Status } from "../state-machine.js";
import { validateTransition } from "../state-machine.js";
import type { FieldChange, Task } from "../types.js";

type ResolveInput = {
  task_id: string;
  expected_rev: number;
  outcome: "done" | "failed" | "cancelled";
  summary: string;
  evidence?: Array<{ kind: string; ref: string }>;
};

type Result =
  | {
      task: Task;
      unblocked: string[];
    }
  | {
      error: {
        code: "TASK_NOT_FOUND";
        message: string;
      };
    }
  | {
      task: Task;
      applied: false;
      code: "STALE_REV" | "INVALID_TRANSITION";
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

export async function taskPoolResolve(input: unknown, db: Database.Database, agent: string): Promise<Result> {
  const args = (input ?? {}) as ResolveInput;

  if (typeof args.task_id !== "string" || args.task_id.trim() === "") {
    return {
      error: {
        code: "TASK_NOT_FOUND",
        message: "task_id is required"
      }
    };
  }

  if (typeof args.expected_rev !== "number") {
    return {
      error: {
        code: "TASK_NOT_FOUND",
        message: "expected_rev is required"
      }
    };
  }

  const taskId = args.task_id.trim();
  const now = new Date().toISOString();
  const currentAgent = agent.trim() || "unknown-agent";

  const currentRow = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow | undefined;

  if (!currentRow) {
    return {
      error: {
        code: "TASK_NOT_FOUND",
        message: `task '${taskId}' not found`
      }
    };
  }

  if (currentRow.rev !== args.expected_rev) {
    return {
      task: rowToTask(currentRow),
      applied: false,
      code: "STALE_REV"
    };
  }

  if (!validateTransition(currentRow.status as Status, args.outcome)) {
    return {
      task: rowToTask(currentRow),
      applied: false,
      code: "INVALID_TRANSITION"
    };
  }

  const tx = db.transaction(() => {
    const updateResult = db
      .prepare(
        `UPDATE tasks
         SET status = ?,
             rev = rev + 1,
             updated_at = ?
         WHERE id = ? AND rev = ?`
      )
      .run(args.outcome, now, taskId, args.expected_rev);

    if (updateResult.changes === 0) {
      const latestRow = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow | undefined;
      if (!latestRow) {
        return {
          error: {
            code: "TASK_NOT_FOUND" as const,
            message: `task '${taskId}' not found`
          }
        };
      }
      return {
        task: rowToTask(latestRow),
        applied: false as const,
        code: "STALE_REV" as const
      };
    }

    if (Array.isArray(args.evidence) && args.evidence.length > 0) {
      const insertEvidenceStmt = db.prepare(
        `INSERT INTO evidence (id, task_id, kind, ref, agent, metadata, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );

      for (const entry of args.evidence) {
        if (!entry || typeof entry.kind !== "string" || typeof entry.ref !== "string") {
          continue;
        }
        insertEvidenceStmt.run(nanoid(), taskId, entry.kind, entry.ref, currentAgent, JSON.stringify({}), now);
      }
    }

    const changes: FieldChange[] = [{ field: "status", before: currentRow.status, after: args.outcome }];

    db.prepare(
      `INSERT INTO events (id, task_id, agent, action, changes, decision_context, timestamp)
       VALUES (?, ?, ?, 'resolve', ?, ?, ?)`
    ).run(nanoid(), taskId, currentAgent, JSON.stringify(changes), args.summary, now);

    const unblockedRows = db
      .prepare(
        `SELECT DISTINCT d.to_task
         FROM task_dependencies d
         WHERE d.from_task = ?
           AND d.type = 'blocks'
           AND NOT EXISTS (
             SELECT 1
             FROM task_dependencies d2
             JOIN tasks blocker ON d2.from_task = blocker.id
             WHERE d2.to_task = d.to_task
               AND d2.type = 'blocks'
               AND blocker.status NOT IN ('done', 'cancelled')
           )`
      )
      .all(taskId) as Array<{ to_task: string }>;

    const updatedRow = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow;

    return {
      task: rowToTask(updatedRow),
      unblocked: unblockedRows.map((row) => row.to_task)
    };
  });

  return tx();
}
