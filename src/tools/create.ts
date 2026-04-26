import { nanoid } from "nanoid";
import type Database from "better-sqlite3";

import type { FieldChange, Task } from "../types.js";

type CreateInput = {
  project: string;
  title: string;
  description?: string;
  priority?: "critical" | "high" | "medium" | "low";
  parent_id?: string;
  assigned_to?: string;
  completion_requirements?: string;
  output_format?: string;
  task_type?: string;
  tags?: string[];
  dependencies?: string[];
};

type Result =
  | {
      task: Task;
      created: true;
    }
  | {
      error: {
        code: "TITLE_INVALID" | "PARENT_NOT_FOUND" | "PROJECT_NOT_FOUND";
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

export async function taskPoolCreate(input: unknown, db: Database.Database, agent: string): Promise<Result> {
  const args = (input ?? {}) as CreateInput;

  if (typeof args.project !== "string" || args.project.trim() === "") {
    return {
      error: {
        code: "PROJECT_NOT_FOUND",
        message: "project is required"
      }
    };
  }

  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (title.length < 5 || title.length > 150) {
    return {
      error: {
        code: "TITLE_INVALID",
        message: "title must be between 5 and 150 characters"
      }
    };
  }

  const now = new Date().toISOString();
  const projectName = args.project.trim();
  const createdBy = agent.trim() || "unknown-agent";

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO projects (id, name, description, status, created_at, updated_at)
       VALUES (?, ?, NULL, 'active', ?, ?)`
    ).run(nanoid(), projectName, now, now);

    const projectRow = db.prepare("SELECT id FROM projects WHERE name = ?").get(projectName) as
      | { id: string }
      | undefined;

    if (!projectRow) {
      return {
        error: {
          code: "PROJECT_NOT_FOUND" as const,
          message: `project '${projectName}' could not be created`
        }
      };
    }

    let depth = 0;
    let parentId: string | null = null;

    if (typeof args.parent_id === "string" && args.parent_id.trim() !== "") {
      const parent = db.prepare("SELECT id, depth FROM tasks WHERE id = ?").get(args.parent_id.trim()) as
        | { id: string; depth: number }
        | undefined;

      if (!parent) {
        return {
          error: {
            code: "PARENT_NOT_FOUND" as const,
            message: `parent task '${args.parent_id.trim()}' not found`
          }
        };
      }

      parentId = parent.id;
      depth = parent.depth + 1;
    }

    const taskId = nanoid();
    const priority = args.priority ?? "medium";
    const tags = Array.isArray(args.tags) ? args.tags : [];

    db.prepare(
      `INSERT INTO tasks (
         id, rev, project_id, parent_id, title, description, priority, status,
         assigned_to, claimed_by, claimed_at, completion_requirements, output_format, task_type,
         tags, properties, flow_id, depth, created_by, created_at, updated_at
       ) VALUES (?, 1, ?, ?, ?, ?, ?, 'todo', ?, NULL, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
    ).run(
      taskId,
      projectRow.id,
      parentId,
      title,
      args.description ?? null,
      priority,
      args.assigned_to ?? null,
      args.completion_requirements ?? null,
      args.output_format ?? null,
      args.task_type ?? null,
      JSON.stringify(tags),
      JSON.stringify({}),
      depth,
      createdBy,
      now,
      now
    );

    if (Array.isArray(args.dependencies) && args.dependencies.length > 0) {
      const insertDependency = db.prepare(
        `INSERT OR IGNORE INTO task_dependencies (id, from_task, to_task, type, created_at)
         VALUES (?, ?, ?, 'blocks', ?)`
      );

      for (const dependencyId of args.dependencies) {
        if (typeof dependencyId !== "string" || dependencyId.trim() === "") {
          continue;
        }
        insertDependency.run(nanoid(), dependencyId.trim(), taskId, now);
      }
    }

    const changes: FieldChange[] = [{ field: "status", before: null, after: "todo" }];

    db.prepare(
      `INSERT INTO events (id, task_id, agent, action, changes, decision_context, timestamp)
       VALUES (?, ?, ?, 'create', ?, NULL, ?)`
    ).run(nanoid(), taskId, createdBy, JSON.stringify(changes), now);

    const createdTask = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as TaskRow;

    return {
      task: rowToTask(createdTask),
      created: true as const
    };
  });

  return tx();
}
