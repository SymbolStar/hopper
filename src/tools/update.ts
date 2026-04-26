import { nanoid } from "nanoid";
import type Database from "better-sqlite3";

import type { ErrorCode, Status } from "../state-machine.js";
import { validateTransition } from "../state-machine.js";
import type { FieldChange, Task } from "../types.js";

type UpdatePatch = {
  title?: string;
  description?: string;
  priority?: "critical" | "high" | "medium" | "low";
  status?: Status;
  tags?: string[];
  properties?: Record<string, unknown>;
  flow_id?: string;
};

type UpdateInput = {
  task_id: string;
  expected_rev: number;
  patch: UpdatePatch;
  decision_context?: string;
};

type Result =
  | {
      task: Task;
      applied: true;
    }
  | {
      task: Task;
      applied: false;
      code: "STALE_REV" | "INVALID_TRANSITION";
    }
  | {
      error: {
        code: "TASK_NOT_FOUND";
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

function normalizePatch(patch: UpdatePatch): Record<string, unknown> {
  const updates: Record<string, unknown> = {};

  if (patch.title !== undefined) {
    updates.title = patch.title;
  }
  if (patch.description !== undefined) {
    updates.description = patch.description;
  }
  if (patch.priority !== undefined) {
    updates.priority = patch.priority;
  }
  if (patch.status !== undefined) {
    updates.status = patch.status;
  }
  if (patch.tags !== undefined) {
    updates.tags = JSON.stringify(patch.tags);
  }
  if (patch.properties !== undefined) {
    updates.properties = JSON.stringify(patch.properties);
  }
  if (patch.flow_id !== undefined) {
    updates.flow_id = patch.flow_id;
  }

  return updates;
}

function toComparableValue(field: string, value: unknown): unknown {
  if ((field === "tags" || field === "properties") && typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

export async function taskPoolUpdate(input: unknown, db: Database.Database, agent: string): Promise<Result> {
  const args = (input ?? {}) as UpdateInput;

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

  if (!args.patch || typeof args.patch !== "object") {
    return {
      error: {
        code: "TASK_NOT_FOUND",
        message: "patch is required"
      }
    };
  }

  const taskId = args.task_id.trim();
  const expectedRev = args.expected_rev;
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

  if (currentRow.rev !== expectedRev) {
    return {
      task: rowToTask(currentRow),
      applied: false,
      code: "STALE_REV"
    };
  }

  if (args.patch.status && !validateTransition(currentRow.status as Status, args.patch.status)) {
    return {
      task: rowToTask(currentRow),
      applied: false,
      code: "INVALID_TRANSITION"
    };
  }

  const normalized = normalizePatch(args.patch);
  const setClauses = Object.keys(normalized).map((field) => `${field} = ?`);
  const setValues = Object.values(normalized);

  const updateSql =
    setClauses.length > 0
      ? `UPDATE tasks SET ${setClauses.join(", ")}, rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?`
      : "UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?";

  const tx = db.transaction(() => {
    const updateResult =
      setClauses.length > 0
        ? db.prepare(updateSql).run(...setValues, now, taskId, expectedRev)
        : db.prepare(updateSql).run(now, taskId, expectedRev);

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

    const updatedRow = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow;

    const changes: FieldChange[] = [];
    for (const [field, afterValue] of Object.entries(normalized)) {
      const beforeValue = (currentRow as Record<string, unknown>)[field];
      const beforeComparable = toComparableValue(field, beforeValue);
      const afterComparable = toComparableValue(field, afterValue);
      if (JSON.stringify(beforeComparable) !== JSON.stringify(afterComparable)) {
        changes.push({
          field,
          before: beforeComparable,
          after: afterComparable
        });
      }
    }

    db.prepare(
      `INSERT INTO events (id, task_id, agent, action, changes, decision_context, timestamp)
       VALUES (?, ?, ?, 'update', ?, ?, ?)`
    ).run(
      nanoid(),
      taskId,
      currentAgent,
      JSON.stringify(changes),
      args.decision_context ?? null,
      now
    );

    return {
      task: rowToTask(updatedRow),
      applied: true as const
    };
  });

  return tx();
}
