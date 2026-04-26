export function runCli(): void {
  // Reserved for future non-MCP command line operations.
  process.stdout.write("task-pool CLI not implemented\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli();
}
