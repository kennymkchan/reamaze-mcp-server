import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatData, formatDate, formatPerson } from "../format.js";
import type { ReamazeClient } from "../reamaze-client.js";
import { READ_ONLY, pageSchema, respond } from "./shared.js";

export function registerContactReadTools(server: McpServer, client: ReamazeClient) {
  server.registerTool(
    "search_contacts",
    {
      description:
        "Search Reamaze contacts by name or email. Useful for finding a customer's email address, including second addresses, before looking up their tickets or orders.",
      inputSchema: {
        query: z.string().min(1).describe("Search query (name or email)"),
        page: pageSchema,
      },
      annotations: READ_ONLY,
    },
    ({ query, page }) =>
      respond("searching contacts", async () => {
        const data = await client.searchContacts(query, page);
        if (data.contacts.length === 0) return `No contacts found for "${query}".`;

        const lines = data.contacts.map((c) => {
          const customData = formatData(c.data);
          return [
            `**${formatPerson(c)}**`,
            `  Phone: ${c.phone || c.mobile || "N/A"} | Created: ${formatDate(c.created_at)}`,
            customData ? `  ${customData}` : null,
            c.notes?.length ? `  Notes: ${c.notes.length} note(s)` : null,
          ]
            .filter(Boolean)
            .join("\n");
        });
        const header = `Found ${data.total_count} contact(s) for "${query}" (page ${page} of ${data.page_count})`;
        return [header, ...lines].join("\n\n");
      })
  );

  server.registerTool(
    "get_contact",
    {
      description:
        "Get detailed information about a Reamaze contact, including staff notes and custom data. Use the email address to look up the contact.",
      inputSchema: { email: z.string().min(1).describe("The contact's email address") },
      annotations: READ_ONLY,
    },
    ({ email }) =>
      respond("getting contact", async () => {
        const c = await client.getContact(email);
        const notes = c.notes?.length
          ? c.notes.map((n) => `  - (${formatDate(n.created_at)}) ${n.body}`).join("\n")
          : "  None";
        return [
          `**${formatPerson(c)}**`,
          `Phone: ${c.phone || c.mobile || "N/A"}`,
          `Created: ${formatDate(c.created_at)}`,
          `Updated: ${formatDate(c.updated_at)}`,
          ``,
          `**Notes:**`,
          notes,
          ``,
          `**Custom Data:** ${formatData(c.data) ?? "None"}`,
        ].join("\n");
      })
  );
}

export function registerContactWriteTools(server: McpServer, client: ReamazeClient) {
  server.registerTool(
    "add_note",
    {
      description:
        "Add an internal note to a Reamaze contact. Notes are only visible to support staff, not the customer.",
      inputSchema: {
        email: z.string().min(1).describe("The contact's email address"),
        body: z.string().trim().min(1).describe("The note content"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ email, body }) =>
      respond("adding note", async () => {
        const note = await client.addNote(email, body);
        return `Note added to contact <${email}>${note.created_at ? ` at ${formatDate(note.created_at)}` : ""}.`;
      })
  );
}
