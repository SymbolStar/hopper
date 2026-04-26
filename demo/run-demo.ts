#!/usr/bin/env tsx
/**
 * Task Pool MCP — Demo Script
 * 
 * Demonstrates the full lifecycle:
 * 1. Create a project with 3 tasks (A, B, C) where B depends on A and C
 * 2. Agent "milly" claims next task (gets A — highest priority, no blockers)
 * 3. Milly updates A to "doing", then resolves A as done
 * 4. Agent "judy" claims next (gets C — B still blocked by C)
 * 5. Judy resolves C → B is unblocked
 * 6. Milly claims next (gets B)
 * 7. Milly resolves B → all tasks done
 * 8. List final state
 */

import { initDb, migrate } from "../src/db.js";
import { taskPoolCreate } from "../src/tools/create.js";
import { taskPoolNext } from "../src/tools/next.js";
import { taskPoolUpdate } from "../src/tools/update.js";
import { taskPoolResolve } from "../src/tools/resolve.js";
import { taskPoolList } from "../src/tools/list.js";

const DB_PATH = process.argv[2] || "/tmp/task-pool-demo.db";

function log(step: string, data: unknown) {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`📍 ${step}`);
  console.log(`${"=".repeat(60)}`);
  console.log(JSON.stringify(data, null, 2));
}

async function main() {
  const db = initDb(DB_PATH);
  migrate(db);

  console.log(`\n🚀 Task Pool Demo — DB: ${DB_PATH}\n`);

  // Step 1: Create 3 tasks
  const taskA = await taskPoolCreate({
    project: "demo-project",
    title: "Task A: Setup database schema",
    description: "Create SQLite schema with WAL mode",
    priority: "critical",
    tags: ["infra", "database"],
  }, db, "main");
  log("Step 1a: Create Task A (critical, no deps)", taskA);

  const taskC = await taskPoolCreate({
    project: "demo-project",
    title: "Task C: Write API documentation",
    description: "Document all 5 MCP tools",
    priority: "medium",
    tags: ["docs"],
  }, db, "main");
  log("Step 1b: Create Task C (medium, no deps)", taskC);

  if (!("task" in taskA) || !("task" in taskC)) {
    throw new Error("Failed to create tasks");
  }

  const taskB = await taskPoolCreate({
    project: "demo-project",
    title: "Task B: Implement core tools",
    description: "Implement list/create/next/update/resolve",
    priority: "high",
    dependencies: [taskA.task.id, taskC.task.id],
    tags: ["core", "implementation"],
  }, db, "main");
  log("Step 1c: Create Task B (high, depends on A + C)", taskB);

  if (!("task" in taskB)) {
    throw new Error("Failed to create task B");
  }

  // Step 2: Milly claims next task
  const millyNext1 = await taskPoolNext({
    project: "demo-project",
    claim: true,
  }, db, "milly");
  log("Step 2: Milly calls next (expects A — critical, no blockers)", millyNext1);

  // Step 3: Milly works on A
  const updateA = await taskPoolUpdate({
    task_id: taskA.task.id,
    expected_rev: taskA.task.rev + 1, // +1 because claim bumped rev
    patch: { status: "doing" },
    decision_context: "Starting database schema work",
  }, db, "milly");
  log("Step 3a: Milly updates A → doing", updateA);

  const resolveA = await taskPoolResolve({
    task_id: taskA.task.id,
    expected_rev: taskA.task.rev + 2,
    outcome: "done",
    summary: "Schema created with all 6 tables + indexes",
    evidence: [
      { kind: "commit", ref: "abc1234" },
      { kind: "file", ref: "src/db.ts" },
    ],
  }, db, "milly");
  log("Step 3b: Milly resolves A → done (B still blocked by C)", resolveA);

  // Step 4: Judy claims next
  const judyNext = await taskPoolNext({
    project: "demo-project",
    claim: true,
  }, db, "judy");
  log("Step 4: Judy calls next (expects C — B still blocked)", judyNext);

  // Step 5: Judy resolves C → B unblocked
  const updateC = await taskPoolUpdate({
    task_id: taskC.task.id,
    expected_rev: taskC.task.rev + 1,
    patch: { status: "doing" },
  }, db, "judy");

  const resolveC = await taskPoolResolve({
    task_id: taskC.task.id,
    expected_rev: taskC.task.rev + 2,
    outcome: "done",
    summary: "All 5 MCP tools documented",
    evidence: [{ kind: "file", ref: "docs/API.md" }],
  }, db, "judy");
  log("Step 5: Judy resolves C → done (B should be UNBLOCKED)", resolveC);

  // Step 6: Milly claims next (should get B now)
  const millyNext2 = await taskPoolNext({
    project: "demo-project",
    claim: true,
  }, db, "milly");
  log("Step 6: Milly calls next (expects B — now unblocked!)", millyNext2);

  // Step 7: Milly resolves B
  if ("tasks" in millyNext2 && millyNext2.tasks.length > 0) {
    const bTask = millyNext2.tasks[0];
    await taskPoolUpdate({
      task_id: bTask.id,
      expected_rev: bTask.rev,
      patch: { status: "doing" },
    }, db, "milly");

    const resolveB = await taskPoolResolve({
      task_id: bTask.id,
      expected_rev: bTask.rev + 1,
      outcome: "done",
      summary: "All core tools implemented and tested",
      evidence: [
        { kind: "pr", ref: "https://github.com/example/task-pool/pull/1" },
        { kind: "note", ref: "34 tests passing" },
      ],
    }, db, "milly");
    log("Step 7: Milly resolves B → done (all tasks complete!)", resolveB);
  }

  // Step 8: Final state
  const finalList = await taskPoolList({
    project: "demo-project",
    include_done: true,
  }, db, "main");
  log("Step 8: Final task list (all done ✅)", finalList);

  // Tail events
  const events = db.prepare(
    "SELECT timestamp, agent, action, task_id FROM events ORDER BY timestamp ASC"
  ).all();
  log("📜 Full Event Timeline", events);

  db.close();
  console.log("\n🎉 Demo complete!\n");
}

main().catch(console.error);
