import type Database from "better-sqlite3";

export async function taskPoolResolve(
  _input: unknown,
  _db: Database.Database,
  _agent: string
): Promise<{ status: string }> {
  return { status: "not implemented" };
}
