import { describe, expect, it } from "vitest";

import { VALID_TRANSITIONS, type Status, validateTransition } from "../src/state-machine.js";

const ALL_STATUSES: Status[] = ["todo", "claimed", "doing", "waiting", "review", "done", "failed", "cancelled"];

describe("state machine", () => {
  it("all valid transitions return true", () => {
    for (const [from, toList] of Object.entries(VALID_TRANSITIONS) as Array<[Status, Status[]]>) {
      for (const to of toList) {
        expect(validateTransition(from, to)).toBe(true);
      }
    }
  });

  it("all invalid transitions return false", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const shouldBeValid = VALID_TRANSITIONS[from].includes(to);
        if (!shouldBeValid) {
          expect(validateTransition(from, to)).toBe(false);
        }
      }
    }
  });

  it("all non-terminal states can transition to cancelled", () => {
    const nonTerminal: Status[] = ["todo", "claimed", "doing", "waiting", "review"];
    for (const from of nonTerminal) {
      expect(validateTransition(from, "cancelled")).toBe(true);
    }
  });

  it("terminal states have no valid transitions", () => {
    const terminal: Status[] = ["done", "failed", "cancelled"];
    for (const from of terminal) {
      for (const to of ALL_STATUSES) {
        expect(validateTransition(from, to)).toBe(false);
      }
    }
  });
});
