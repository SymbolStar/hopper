export type Status =
  | "todo"
  | "claimed"
  | "doing"
  | "waiting"
  | "review"
  | "done"
  | "failed"
  | "cancelled";

export const VALID_TRANSITIONS: Record<Status, Status[]> = {
  todo: ["claimed", "cancelled"],
  claimed: ["doing", "todo", "cancelled"],
  doing: ["waiting", "review", "done", "failed", "cancelled"],
  waiting: ["doing", "cancelled"],
  review: ["done", "doing", "cancelled"],
  done: [],
  failed: [],
  cancelled: []
};

export function validateTransition(from: Status, to: Status): boolean {
  return VALID_TRANSITIONS[from].includes(to);
}

export type ErrorCode =
  | "STALE_REV"
  | "INVALID_TRANSITION"
  | "CLAIM_CONFLICT"
  | "DEPENDENCY_NOT_DONE"
  | "PROJECT_NOT_FOUND"
  | "TASK_NOT_FOUND"
  | "PARENT_NOT_FOUND"
  | "TITLE_INVALID";
