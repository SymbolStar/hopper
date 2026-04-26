import { describe, expect, it } from "vitest";

import { initDb, migrate } from "../src/db.js";
import { taskPoolCreate } from "../src/tools/create.js";
import { taskPoolList } from "../src/tools/list.js";
import { taskPoolNext } from "../src/tools/next.js";
import { taskPoolResolve } from "../src/tools/resolve.js";
import { taskPoolUpdate } from "../src/tools/update.js";

function setupDb() {
  const db = initDb(":memory:");
  migrate(db);
  return db;
}

describe("tools:create", () => {
  it("creates a task successfully with all fields", async () => {
    const db = setupDb();
    try {
      const result = await taskPoolCreate(
        {
          project: "proj-a",
          title: "Build integration tests",
          description: "desc",
          priority: "high",
          assigned_to: "agent-b",
          completion_requirements: "all green",
          output_format: "markdown",
          task_type: "feature",
          tags: ["backend", "test"]
        },
        db,
        "agent-a"
      );

      expect("task" in result && result.created).toBe(true);
      if (!("task" in result)) {
        throw new Error("unexpected create result");
      }
      expect(result.task.title).toBe("Build integration tests");
      expect(result.task.priority).toBe("high");
      expect(result.task.assigned_to).toBe("agent-b");
      expect(result.task.tags).toEqual(["backend", "test"]);
      expect(result.task.created_by).toBe("agent-a");
    } finally {
      db.close();
    }
  });

  it("auto-creates project if not exists", async () => {
    const db = setupDb();
    try {
      const result = await taskPoolCreate(
        { project: "new-proj", title: "Implement queue parser" },
        db,
        "agent-a"
      );

      expect("task" in result).toBe(true);
      const project = db.prepare("SELECT name FROM projects WHERE name = ?").get("new-proj") as
        | { name: string }
        | undefined;
      expect(project?.name).toBe("new-proj");
    } finally {
      db.close();
    }
  });

  it("returns TITLE_INVALID for title < 5 chars", async () => {
    const db = setupDb();
    try {
      const result = await taskPoolCreate({ project: "p", title: "abcd" }, db, "agent-a");
      expect("error" in result).toBe(true);
      if (!("error" in result)) {
        throw new Error("expected error");
      }
      expect(result.error.code).toBe("TITLE_INVALID");
    } finally {
      db.close();
    }
  });

  it("returns PARENT_NOT_FOUND for invalid parent_id", async () => {
    const db = setupDb();
    try {
      const result = await taskPoolCreate(
        { project: "p", title: "Valid title here", parent_id: "missing-parent" },
        db,
        "agent-a"
      );

      expect("error" in result).toBe(true);
      if (!("error" in result)) {
        throw new Error("expected error");
      }
      expect(result.error.code).toBe("PARENT_NOT_FOUND");
    } finally {
      db.close();
    }
  });

  it("sets depth correctly for child tasks", async () => {
    const db = setupDb();
    try {
      const parent = await taskPoolCreate(
        { project: "p", title: "Parent task title" },
        db,
        "agent-a"
      );
      if (!("task" in parent)) {
        throw new Error("expected parent task");
      }

      const child = await taskPoolCreate(
        { project: "p", title: "Child task title", parent_id: parent.task.id },
        db,
        "agent-a"
      );
      if (!("task" in child)) {
        throw new Error("expected child task");
      }

      expect(parent.task.depth).toBe(0);
      expect(child.task.depth).toBe(1);
    } finally {
      db.close();
    }
  });

  it("writes event on create", async () => {
    const db = setupDb();
    try {
      const result = await taskPoolCreate(
        { project: "p", title: "Eventful task title" },
        db,
        "agent-a"
      );
      if (!("task" in result)) {
        throw new Error("expected task");
      }

      const event = db
        .prepare("SELECT action, agent FROM events WHERE task_id = ?")
        .get(result.task.id) as
        | {
            action: string;
            agent: string;
          }
        | undefined;

      expect(event?.action).toBe("create");
      expect(event?.agent).toBe("agent-a");
    } finally {
      db.close();
    }
  });
});

describe("tools:list", () => {
  it("lists tasks filtered by project", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p1", title: "Task one in p1" }, db, "agent-a");
      await taskPoolCreate({ project: "p2", title: "Task one in p2" }, db, "agent-a");

      const list = await taskPoolList({ project: "p1" }, db, "agent-a");
      expect("tasks" in list).toBe(true);
      if (!("tasks" in list)) {
        throw new Error("expected tasks list");
      }

      expect(list.tasks).toHaveLength(1);
      expect(list.tasks[0].title).toBe("Task one in p1");
    } finally {
      db.close();
    }
  });

  it("respects include_done flag", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Task to complete" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { status: "claimed" }
        },
        db,
        "agent-a"
      );

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 1,
          patch: { status: "doing" }
        },
        db,
        "agent-a"
      );

      await taskPoolResolve(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 2,
          outcome: "done",
          summary: "done"
        },
        db,
        "agent-a"
      );

      const activeOnly = await taskPoolList({ project: "p" }, db, "agent-a");
      const withDone = await taskPoolList({ project: "p", include_done: true }, db, "agent-a");

      if (!("tasks" in activeOnly) || !("tasks" in withDone)) {
        throw new Error("expected list results");
      }

      expect(activeOnly.tasks).toHaveLength(0);
      expect(withDone.tasks).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("returns correct stats", async () => {
    const db = setupDb();
    try {
      const t1 = await taskPoolCreate({ project: "p", title: "Task one stats" }, db, "agent-a");
      const t2 = await taskPoolCreate({ project: "p", title: "Task two stats" }, db, "agent-a");
      if (!("task" in t1) || !("task" in t2)) {
        throw new Error("expected tasks");
      }

      await taskPoolUpdate(
        { task_id: t1.task.id, expected_rev: t1.task.rev, patch: { status: "claimed" } },
        db,
        "agent-a"
      );

      const list = await taskPoolList({ project: "p", include_done: true }, db, "agent-a");
      if (!("stats" in list)) {
        throw new Error("expected stats");
      }

      expect(list.stats.claimed).toBe(1);
      expect(list.stats.todo).toBe(1);
    } finally {
      db.close();
    }
  });

  it("filters by priority, status, assigned_to", async () => {
    const db = setupDb();
    try {
      const match = await taskPoolCreate(
        {
          project: "p",
          title: "Matching filter task",
          priority: "critical",
          assigned_to: "alice"
        },
        db,
        "agent-a"
      );
      const other = await taskPoolCreate(
        {
          project: "p",
          title: "Other filter task",
          priority: "low",
          assigned_to: "bob"
        },
        db,
        "agent-a"
      );
      if (!("task" in match) || !("task" in other)) {
        throw new Error("expected tasks");
      }

      await taskPoolUpdate(
        {
          task_id: match.task.id,
          expected_rev: match.task.rev,
          patch: { status: "claimed" }
        },
        db,
        "agent-a"
      );

      const result = await taskPoolList(
        {
          project: "p",
          include_done: true,
          priority: ["critical"],
          status: ["claimed"],
          assigned_to: "alice"
        },
        db,
        "agent-a"
      );

      if (!("tasks" in result)) {
        throw new Error("expected tasks");
      }

      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].id).toBe(match.task.id);
    } finally {
      db.close();
    }
  });
});

describe("tools:next", () => {
  it("returns highest priority task first", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p", title: "Medium priority task", priority: "medium" }, db, "agent-a");
      await taskPoolCreate({ project: "p", title: "Critical priority task", priority: "critical" }, db, "agent-a");

      const next = await taskPoolNext({ project: "p", claim: false, count: 2 }, db, "agent-a");
      if (!("tasks" in next)) {
        throw new Error("expected tasks");
      }

      expect(next.tasks[0].priority).toBe("critical");
      expect(next.tasks[1].priority).toBe("medium");
    } finally {
      db.close();
    }
  });

  it("claim sets status to claimed and claimed_by to agent", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p", title: "Claim me task" }, db, "agent-a");

      const next = await taskPoolNext({ project: "p", claim: true }, db, "agent-z");
      if (!("tasks" in next)) {
        throw new Error("expected tasks");
      }

      expect(next.tasks).toHaveLength(1);
      expect(next.tasks[0].status).toBe("claimed");
      expect(next.tasks[0].claimed_by).toBe("agent-z");
    } finally {
      db.close();
    }
  });

  it("returns claim-conflict-like behavior with one successful claimer", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p", title: "Single claim task" }, db, "seed");

      const first = await taskPoolNext({ project: "p", claim: true }, db, "a");
      const second = await taskPoolNext({ project: "p", claim: true }, db, "b");

      if (!("tasks" in first) || !("tasks" in second)) {
        throw new Error("expected tasks");
      }

      expect(first.tasks).toHaveLength(1);
      expect(second.tasks).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("returns your_claims list", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p", title: "Claim list task" }, db, "seed");
      await taskPoolNext({ project: "p", claim: true }, db, "agent-a");

      const next = await taskPoolNext({ project: "p", claim: false }, db, "agent-a");
      if (!("your_claims" in next)) {
        throw new Error("expected your_claims");
      }

      expect(next.your_claims.length).toBeGreaterThanOrEqual(1);
      expect(next.your_claims[0].claimed_by).toBe("agent-a");
    } finally {
      db.close();
    }
  });

  it("respects claim TTL and allows re-claim after expiration", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p", title: "TTL claim task" }, db, "seed");
      const first = await taskPoolNext({ project: "p", claim: true }, db, "agent-a");
      if (!("tasks" in first) || first.tasks.length === 0) {
        throw new Error("expected first claim");
      }

      db.prepare("UPDATE tasks SET status = 'todo', claimed_at = ? WHERE id = ?").run(
        new Date(Date.now() - 2 * 60 * 1000).toISOString(),
        first.tasks[0].id
      );

      const second = await taskPoolNext(
        { project: "p", claim: true, claim_ttl_minutes: 1 },
        db,
        "agent-b"
      );

      if (!("tasks" in second)) {
        throw new Error("expected second claim");
      }

      expect(second.tasks).toHaveLength(1);
      expect(second.tasks[0].claimed_by).toBe("agent-b");
    } finally {
      db.close();
    }
  });
});

describe("tools:update", () => {
  it("updates title and priority successfully", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Original task title" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      const updated = await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { title: "Updated task title", priority: "critical" }
        },
        db,
        "agent-a"
      );

      expect("task" in updated && updated.applied).toBe(true);
      if (!("task" in updated)) {
        throw new Error("expected updated task");
      }
      expect(updated.task.title).toBe("Updated task title");
      expect(updated.task.priority).toBe("critical");
    } finally {
      db.close();
    }
  });

  it("returns STALE_REV on revision mismatch", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Revision task title" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      const stale = await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 1,
          patch: { title: "Should not apply" }
        },
        db,
        "agent-a"
      );

      expect("code" in stale).toBe(true);
      if (!("code" in stale)) {
        throw new Error("expected stale code");
      }
      expect(stale.code).toBe("STALE_REV");
    } finally {
      db.close();
    }
  });

  it("returns INVALID_TRANSITION for bad status change", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Bad transition task" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      await taskPoolUpdate(
        { task_id: created.task.id, expected_rev: created.task.rev, patch: { status: "claimed" } },
        db,
        "agent-a"
      );
      await taskPoolUpdate(
        { task_id: created.task.id, expected_rev: created.task.rev + 1, patch: { status: "doing" } },
        db,
        "agent-a"
      );
      await taskPoolResolve(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 2,
          outcome: "done",
          summary: "complete"
        },
        db,
        "agent-a"
      );

      const invalid = await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 3,
          patch: { status: "doing" }
        },
        db,
        "agent-a"
      );

      expect("code" in invalid).toBe(true);
      if (!("code" in invalid)) {
        throw new Error("expected invalid code");
      }
      expect(invalid.code).toBe("INVALID_TRANSITION");
    } finally {
      db.close();
    }
  });

  it("allows any non-terminal status to cancelled", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Cancel transition task" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      const cancelled = await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { status: "cancelled" }
        },
        db,
        "agent-a"
      );

      expect("task" in cancelled && cancelled.applied).toBe(true);
      if (!("task" in cancelled)) {
        throw new Error("expected cancelled task");
      }
      expect(cancelled.task.status).toBe("cancelled");
    } finally {
      db.close();
    }
  });

  it("records event with field changes", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Event update task" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { title: "Updated event title", priority: "high" }
        },
        db,
        "agent-b"
      );

      const event = db
        .prepare(
          `SELECT action, agent, changes
           FROM events
           WHERE task_id = ? AND action = 'update'
           ORDER BY timestamp DESC
           LIMIT 1`
        )
        .get(created.task.id) as
        | {
            action: string;
            agent: string;
            changes: string;
          }
        | undefined;

      expect(event?.action).toBe("update");
      expect(event?.agent).toBe("agent-b");
      const changes = JSON.parse(event?.changes ?? "[]") as Array<{ field: string }>;
      expect(changes.map((c) => c.field)).toEqual(expect.arrayContaining(["title", "priority"]));
    } finally {
      db.close();
    }
  });
});

describe("tools:resolve", () => {
  it("resolves task as done with evidence", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Resolve evidence task" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { status: "claimed" }
        },
        db,
        "agent-a"
      );

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 1,
          patch: { status: "doing" }
        },
        db,
        "agent-a"
      );

      const resolved = await taskPoolResolve(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 2,
          outcome: "done",
          summary: "complete",
          evidence: [{ kind: "log", ref: "build://123" }]
        },
        db,
        "agent-a"
      );

      expect("task" in resolved).toBe(true);
      if (!("task" in resolved)) {
        throw new Error("expected task");
      }
      expect(resolved.task.status).toBe("done");

      const evidenceCount = db
        .prepare("SELECT COUNT(*) AS count FROM evidence WHERE task_id = ?")
        .get(created.task.id) as { count: number };
      expect(evidenceCount.count).toBe(1);
    } finally {
      db.close();
    }
  });

  it("returns STALE_REV on revision mismatch", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Resolve stale rev" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      const resolved = await taskPoolResolve(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 1,
          outcome: "done",
          summary: "won't apply"
        },
        db,
        "agent-a"
      );

      expect("code" in resolved).toBe(true);
      if (!("code" in resolved)) {
        throw new Error("expected stale code");
      }
      expect(resolved.code).toBe("STALE_REV");
    } finally {
      db.close();
    }
  });

  it("calculates unblocked tasks correctly", async () => {
    const db = setupDb();
    try {
      const a = await taskPoolCreate({ project: "p", title: "Task A parent block" }, db, "agent-a");
      const c = await taskPoolCreate({ project: "p", title: "Task C parent block" }, db, "agent-a");
      if (!("task" in a) || !("task" in c)) {
        throw new Error("expected blocking tasks");
      }

      const b = await taskPoolCreate(
        {
          project: "p",
          title: "Task B blocked by A and C",
          dependencies: [a.task.id, c.task.id]
        },
        db,
        "agent-a"
      );
      if (!("task" in b)) {
        throw new Error("expected blocked task");
      }

      await taskPoolUpdate(
        { task_id: a.task.id, expected_rev: a.task.rev, patch: { status: "claimed" } },
        db,
        "agent-a"
      );
      await taskPoolUpdate(
        { task_id: a.task.id, expected_rev: a.task.rev + 1, patch: { status: "doing" } },
        db,
        "agent-a"
      );
      const resolvedA = await taskPoolResolve(
        {
          task_id: a.task.id,
          expected_rev: a.task.rev + 2,
          outcome: "done",
          summary: "A done"
        },
        db,
        "agent-a"
      );

      if (!("unblocked" in resolvedA)) {
        throw new Error("expected unblocked list");
      }
      expect(resolvedA.unblocked).not.toContain(b.task.id);

      await taskPoolUpdate(
        { task_id: c.task.id, expected_rev: c.task.rev, patch: { status: "claimed" } },
        db,
        "agent-a"
      );
      await taskPoolUpdate(
        { task_id: c.task.id, expected_rev: c.task.rev + 1, patch: { status: "doing" } },
        db,
        "agent-a"
      );
      const resolvedC = await taskPoolResolve(
        {
          task_id: c.task.id,
          expected_rev: c.task.rev + 2,
          outcome: "done",
          summary: "C done"
        },
        db,
        "agent-a"
      );

      if (!("unblocked" in resolvedC)) {
        throw new Error("expected unblocked list");
      }
      expect(resolvedC.unblocked).toContain(b.task.id);
    } finally {
      db.close();
    }
  });

  it("inserts evidence records", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Evidence records task" }, db, "agent-a");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { status: "claimed" }
        },
        db,
        "agent-a"
      );

      await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 1,
          patch: { status: "doing" }
        },
        db,
        "agent-a"
      );

      await taskPoolResolve(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev + 2,
          outcome: "done",
          summary: "resolved with multiple evidence",
          evidence: [
            { kind: "url", ref: "https://example.com/a" },
            { kind: "log", ref: "run://42" }
          ]
        },
        db,
        "agent-a"
      );

      const count = db
        .prepare("SELECT COUNT(*) AS count FROM evidence WHERE task_id = ?")
        .get(created.task.id) as { count: number };

      expect(count.count).toBe(2);
    } finally {
      db.close();
    }
  });
});
