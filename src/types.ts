import type { Status } from "./state-machine.js";

export interface Project {
  id: string;
  name: string;
  description?: string | null;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: string;
  rev: number;
  project_id: string;
  parent_id?: string | null;
  title: string;
  description?: string | null;
  priority: "critical" | "high" | "medium" | "low";
  status: Status;
  assigned_to?: string | null;
  claimed_by?: string | null;
  claimed_at?: string | null;
  completion_requirements?: string | null;
  output_format?: string | null;
  task_type?: string | null;
  tags: string[];
  properties: Record<string, unknown>;
  flow_id?: string | null;
  depth: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface TaskDependency {
  id: string;
  from_task: string;
  to_task: string;
  type: "blocks" | string;
  created_at: string;
}

export interface Evidence {
  id: string;
  task_id: string;
  kind: string;
  ref: string;
  agent: string;
  metadata: Record<string, unknown>;
  timestamp: string;
}

export interface Event {
  id: string;
  task_id: string;
  agent: string;
  action: string;
  changes: FieldChange[];
  decision_context?: string | null;
  timestamp: string;
}

export interface Agent {
  id: string;
  display_name?: string | null;
  status: "online" | "offline" | "busy";
  last_seen_at?: string | null;
  capabilities: string[];
  config: Record<string, unknown>;
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}
