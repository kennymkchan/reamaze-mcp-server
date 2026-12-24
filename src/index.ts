#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { checkTimeZone } from "./format.js";
import { ReamazeClient } from "./reamaze-client.js";
import { createServer } from "./server.js";

async function main() {
  checkTimeZone();
  const readOnly = /^(1|true|yes)$/i.test(process.env.REAMAZE_READ_ONLY ?? "");
  const server = createServer(new ReamazeClient(), { readOnly });
  await server.connect(new StdioServerTransport());
  console.error(`Reamaze MCP server running on stdio${readOnly ? " (read-only)" : ""}`);
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
