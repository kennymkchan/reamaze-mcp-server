import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatPerson, preview } from "../format.js";
import type { ReamazeClient } from "../reamaze-client.js";
import { REPORTS } from "../types.js";
import { READ_ONLY, respond } from "./shared.js";

export function registerAccountTools(server: McpServer, client: ReamazeClient) {
  server.registerTool(
    "list_response_templates",
    {
      description:
        "List canned response templates from Reamaze. With a query, returns the full text of templates whose name, subject or body contains it; without one, returns previews of all templates.",
      inputSchema: {
        query: z.string().optional().describe("Optional keyword to filter templates"),
      },
      annotations: READ_ONLY,
    },
    ({ query }) =>
      respond("listing templates", async () => {
        const needle = query?.trim().toLowerCase();
        // Filtered here because the API's own search misses matching templates.
        const templates = (await client.listResponseTemplates()).filter(
          (t) =>
            !needle ||
            [t.name, t.subject, t.body].some((s) => s?.toLowerCase().includes(needle))
        );
        if (templates.length === 0) {
          return needle
            ? `No response templates found for "${query}".`
            : "No response templates found.";
        }
        const lines = templates.map(
          (t) => `**[${t.id}] ${t.name}**\n${needle ? t.body : preview(t.body)}`
        );
        return `Found ${templates.length} template(s)\n\n${lines.join("\n\n---\n\n")}`;
      })
  );

  server.registerTool(
    "get_account_info",
    {
      description:
        "List the account's channels (slugs for the channel filters) and staff (emails for assigning conversations).",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      respond("getting account info", async () => {
        const [channels, staff] = await Promise.all([client.listChannels(), client.listStaff()]);
        return [
          "**Channels**",
          ...channels.map((c) => `  - ${c.slug}: ${c.name}${c.email ? ` <${c.email}>` : ""}`),
          "",
          "**Staff**",
          ...staff.map((s) => `  - ${formatPerson(s)}`),
        ].join("\n");
      })
  );

  server.registerTool(
    "get_report",
    {
      description:
        "Get a Reamaze support report as JSON: volume (conversations per day), response_time (per day, with averages and trends), channel_summary (activity per channel), staff (per staff member) or tags (count per tag). Times are in seconds. Some Reamaze plans leave out some reports.",
      inputSchema: {
        report: z.enum(REPORTS).describe("Which report to get"),
        start_date: z
          .string()
          .optional()
          .describe("First day, YYYY-MM-DD. Defaults to 30 days ago; the range can be up to a year"),
        end_date: z.string().optional().describe("Last day, YYYY-MM-DD. Defaults to today"),
      },
      annotations: READ_ONLY,
    },
    ({ report, start_date, end_date }) =>
      respond(`getting ${report} report`, async () =>
        JSON.stringify(await client.getReport(report, start_date, end_date))
      )
  );
}
