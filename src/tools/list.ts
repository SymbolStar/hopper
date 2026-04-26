import type Database from "better-sqlite3";

import type { Status } from "../state-machine.js";
import type { Task } from "../types.js";

type Result =
  | {
      tasks: Task[];
      total: number;
      stats: Record<Status, number>;
    }
  | {
      error: {
        code: "PROJECT_NOT_FOUND";
        message: string;
      };
    };

type ListInput = {
  project: string;
  status?: Status[];
  priority?: Array<"critical" | "high" | "medium" | "low">;
  assigned_to?: string;
  claimed_by?: string;
  tags?: string[];
  include_done?: boolean;
  limit?: number;
  offset?: number;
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

export async function taskPoolList(input: unknown, db: Database.Database, _agent: string): Promise<Result> {
  const args = (input ?? {}) as ListInput;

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
      tasks: [],
      total: 0,
      stats: {
        todo: 0,
        claimed: 0,
        doing: 0,
        waiting: 0,
        review: 0,
        done: 0,
        failed: 0,
        cancelled: 0
      }
    };
  }

  const includeDone = args.include_done ?? false;
  const limit = Math.min(Math.max(args.limit ?? 50, 1), 200);
  const offset = Math.max(args.offset ?? 0, 0);

  const whereClauses: string[] = ["project_id = ?"];
  const params: unknown[] = [project.id];

  if (!includeDone) {
    whereClauses.push("status NOT IN ('done', 'failed', 'cancelled')");
  }

  if (Array.isArray(args.status) && args.status.length > 0) {
    const placeholders = args.status.map(() => "?").join(", ");
    whereClauses.push(`status IN (${placeholders})`);
    params.push(...args.status);
  }

  if (Array.isArray(args.priority) && args.priority.length > 0) {
    const placeholders = args.priority.map(() => "?").join(", ");
    whereClauses.push(`priority IN (${placeholders})`);
    params.push(...args.priority);
  }

  if (typeof args.assigned_to === "string" && args.assigned_to.trim() !== "") {
    whereClauses.push("assigned_to = ?");
    params.push(args.assigned_to.trim());
  }

  if (typeof args.claimed_by === "string" && args.claimed_by.trim() !== "") {
    whereClauses.push("claimed_by = ?");
    params.push(args.claimed_by.trim());
  }

  if (Array.isArray(args.tags) && args.tags.length > 0) {
    for (const tag of args.tags) {
      whereClauses.push("EXISTS (SELECT 1 FROM json_each(tasks.tags) WHERE json_each.value = ?)");
      params.push(tag);
    }
  }

  const whereSql = whereClauses.join(" AND ");

  const taskRows = db
    .prepare(
      `SELECT *
       FROM tasks
       WHERE ${whereSql}
       ORDER BY updated_at ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as TaskRow[];

  const totalRow = db.prepare(`SELECT COUNT(*) AS total FROM tasks WHERE ${whereSql}`).get(...params) as {
    total: number;
  };

  const statsRows = db
    .prepare(
      `SELECT status, COUNT(*) AS count
       FROM tasks
       WHERE project_id = ?
       GROUP BY status`
    )
    .all(project.id) as Array<{ status: Status; count: number }>;

  const stats: Record<Status, number> = {
    todo: 0,
    claimed: 0,
    doing: 0,
    waiting: 0,
    review: 0,
    done: 0,
    failed: 0,
    cancelled: 0
  };

  for (const row of statsRows) {
    stats[row.status] = row.count;
  }

  return {
    tasks: taskRows.map(rowToTask),
    total: totalRow.total,
    stats
  };
}
