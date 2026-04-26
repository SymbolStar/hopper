import { describe, expect, it } from "vitest";

import { initDb, migrate } from "../src/db.js";
import { taskPoolCreate } from "../src/tools/create.js";
import { taskPoolNext } from "../src/tools/next.js";
import { taskPoolUpdate } from "../src/tools/update.js";

function setupDb() {
  const db = initDb(":memory:");
  migrate(db);
  return db;
}

describe("concurrency", () => {
  it("two agents claiming same task: only one succeeds", async () => {
    const db = setupDb();
    try {
      await taskPoolCreate({ project: "p", title: "Single claim concurrent" }, db, "seed");

      const a = await taskPoolNext({ project: "p", claim: true }, db, "agent-a");
      const b = await taskPoolNext({ project: "p", claim: true }, db, "agent-b");

      if (!("tasks" in a) || !("tasks" in b)) {
        throw new Error("expected tasks arrays");
      }

      expect(a.tasks.length + b.tasks.length).toBe(1);
    } finally {
      db.close();
    }
  });

  it("two agents update same task: second gets STALE_REV", async () => {
    const db = setupDb();
    try {
      const created = await taskPoolCreate({ project: "p", title: "Concurrent update task" }, db, "seed");
      if (!("task" in created)) {
        throw new Error("expected task");
      }

      const first = await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { title: "First write" }
        },
        db,
        "agent-a"
      );

      const second = await taskPoolUpdate(
        {
          task_id: created.task.id,
          expected_rev: created.task.rev,
          patch: { title: "Second write" }
        },
        db,
        "agent-b"
      );

      expect("applied" in first && first.applied).toBe(true);
      expect("code" in second).toBe(true);
      if (!("code" in second)) {
        throw new Error("expected stale code");
      }
      expect(second.code).toBe("STALE_REV");
    } finally {
      db.close();
    }
  });
});
