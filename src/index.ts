import os from "node:os";
import path from "node:path";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult
} from "@modelcontextprotocol/sdk/types.js";

import { initDb, migrate } from "./db.js";
import { taskPoolCreate } from "./tools/create.js";
import { taskPoolList } from "./tools/list.js";
import { taskPoolNext } from "./tools/next.js";
import { taskPoolResolve } from "./tools/resolve.js";
import { taskPoolUpdate } from "./tools/update.js";

function expandHome(p: string): string {
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

const TASK_POOL_DB = expandHome(
  process.env.TASK_POOL_DB ?? "~/.openclaw/state/task-pool.db"
);

const TASK_POOL_AGENT = process.env.TASK_POOL_AGENT ?? "unknown-agent";

const db = initDb(TASK_POOL_DB);
migrate(db);

const tools = [
  {
    name: "task_pool.list",
    description: "List tasks/projects from task pool",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name (required)" },
        status: {
          type: "array",
          items: {
            enum: ["todo", "claimed", "doing", "waiting", "review", "done", "failed", "cancelled"]
          }
        },
        priority: {
          type: "array",
          items: { enum: ["critical", "high", "medium", "low"] }
        },
        assigned_to: { type: "string" },
        claimed_by: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        include_done: { type: "boolean", default: false },
        limit: { type: "integer", default: 50, maximum: 200 },
        offset: { type: "integer", default: 0 }
      },
      required: ["project"]
    }
  },
  {
    name: "task_pool.create",
    description: "Create task/project records",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name" },
        title: { type: "string", description: "Task title (5-150 chars)" },
        description: { type: "string" },
        priority: { enum: ["critical", "high", "medium", "low"], default: "medium" },
        parent_id: { type: "string" },
        assigned_to: { type: "string" },
        completion_requirements: { type: "string" },
        output_format: { type: "string" },
        task_type: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        dependencies: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs this depends on"
        }
      },
      required: ["project", "title"]
    }
  },
  {
    name: "task_pool.next",
    description: "Select next task for an agent",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        count: { type: "integer", default: 1, minimum: 1, maximum: 50 },
        claim: { type: "boolean", default: true },
        claim_ttl_minutes: { type: "integer", default: 60 }
      },
      required: ["project"]
    }
  },
  {
    name: "task_pool.update",
    description: "Update task fields/status",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        expected_rev: { type: "integer" },
        patch: {
          type: "object",
          properties: {
            title: { type: "string" },
            description: { type: "string" },
            priority: { enum: ["critical", "high", "medium", "low"] },
            status: {
              enum: ["todo", "claimed", "doing", "waiting", "review", "done", "failed", "cancelled"]
            },
            tags: { type: "array", items: { type: "string" } },
            properties: { type: "object" },
            flow_id: { type: "string" }
          }
        },
        decision_context: { type: "string" }
      },
      required: ["task_id", "expected_rev", "patch"]
    }
  },
  {
    name: "task_pool.resolve",
    description: "Resolve/complete a task",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        expected_rev: { type: "integer" },
        outcome: { enum: ["done", "failed", "cancelled"] },
        summary: { type: "string" },
        evidence: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string" },
              ref: { type: "string" }
            },
            required: ["kind", "ref"]
          }
        }
      },
      required: ["task_id", "expected_rev", "outcome", "summary"]
    }
  }
] as const;

const server = new Server(
  {
    name: "task-pool",
    version: "0.1.0"
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...tools] }));

server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
  const toolName = request.params.name;
  const args = request.params.arguments ?? {};

  let result: unknown;

  switch (toolName) {
    case "task_pool.list":
      result = await taskPoolList(args, db, TASK_POOL_AGENT);
      break;
    case "task_pool.create":
      result = await taskPoolCreate(args, db, TASK_POOL_AGENT);
      break;
    case "task_pool.next":
      result = await taskPoolNext(args, db, TASK_POOL_AGENT);
      break;
    case "task_pool.update":
      result = await taskPoolUpdate(args, db, TASK_POOL_AGENT);
      break;
    case "task_pool.resolve":
      result = await taskPoolResolve(args, db, TASK_POOL_AGENT);
      break;
    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(result)
      }
    ]
  };
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  process.stderr.write(`Failed to start task-pool MCP server: ${String(error)}\n`);
  process.exit(1);
});
