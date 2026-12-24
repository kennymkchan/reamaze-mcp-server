import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatDate, statusLabel } from "../format.js";
import type { ConversationUpdates, ReamazeClient } from "../reamaze-client.js";
import { STATUS_NAMES_TO_VALUES } from "../types.js";
import { errorMessage, respond, slugSchema, statusSchema } from "./shared.js";

const UPDATE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

interface Changes {
  status?: z.infer<typeof statusSchema>;
  hold_until?: string;
  assignee?: string;
  tags?: string[];
  add_tags?: string[];
  remove_tags?: string[];
}

async function applyUpdate(client: ReamazeClient, slug: string, changes: Changes) {
  const { status, hold_until, assignee, tags, add_tags, remove_tags } = changes;
  if (hold_until && status !== "on hold") {
    throw new Error('hold_until needs status "on hold".');
  }
  const editsTags = Boolean(add_tags?.length || remove_tags?.length);
  if (tags && editsTags) {
    throw new Error("Use either tags or add_tags/remove_tags, not both.");
  }

  const updates: ConversationUpdates = {};
  if (status) updates.status = STATUS_NAMES_TO_VALUES[status];
  if (hold_until) updates.hold_until = hold_until;
  if (assignee) updates.assignee = assignee;
  if (tags) updates.tag_list = tags;

  if (!editsTags && Object.keys(updates).length === 0) {
    throw new Error("Nothing to update: give a status, assignee or tags.");
  }
  if (editsTags) {
    // The API only takes the full tag list, so merge with what is there now.
    const removed = new Set(remove_tags?.map((t) => t.toLowerCase()));
    const current = (await client.getConversation(slug)).tag_list ?? [];
    const kept = current.filter((t) => !removed.has(t.toLowerCase()));
    const present = new Set(kept.map((t) => t.toLowerCase()));
    const added = (add_tags ?? []).filter((t) => !present.has(t.toLowerCase()));
    updates.tag_list = [...kept, ...added];
  }
  return client.updateConversation(slug, updates);
}

export function registerConversationWriteTools(server: McpServer, client: ReamazeClient) {
  server.registerTool(
    "reply_to_conversation",
    {
      description: `Send a reply to a Reamaze conversation, optionally setting its status afterwards.

  IMPORTANT — SEND SAFETY: Before calling this tool, you MUST present the full draft reply to the user and get explicit approval (e.g. "Approved, send it" or "Yes, send"). Do NOT call this tool without user confirmation. This sends a real message to the customer (or internal note if internal=true).`,
      inputSchema: {
        slug: slugSchema,
        body: z.string().trim().min(1).describe("The message body, in Markdown (not HTML)"),
        internal: z
          .boolean()
          .default(false)
          .describe("If true, sends as an internal note (not visible to customer)"),
        then_status: statusSchema
          .optional()
          .describe('Status to set once the message is sent, e.g. "archived"'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ slug, body, internal, then_status }) =>
      respond("sending reply", async () => {
        const createdAt = await client.createMessage(slug, body, internal);
        const sent = `Successfully sent ${internal ? "internal note" : "reply"} to conversation [${slug}]${createdAt ? ` at ${formatDate(createdAt)}` : ""}.`;
        if (!then_status) return sent;

        // The message is out, so a failure here must not read as a failed send.
        try {
          const c = await client.updateConversation(slug, {
            status: STATUS_NAMES_TO_VALUES[then_status],
          });
          return `${sent} Status is now ${statusLabel(c.status)}.`;
        } catch (error) {
          return `${sent}\nWARNING: the message was sent, but setting the status to "${then_status}" failed: ${errorMessage(error)}\nDo NOT send the message again. Retry only the status with update_conversation.`;
        }
      })
  );

  server.registerTool(
    "update_conversation",
    {
      description:
        "Update a Reamaze conversation's status, assignee, or tags. Use this to archive tickets, put them on hold, reassign them, or tag them.",
      inputSchema: {
        slug: slugSchema,
        status: statusSchema.optional().describe("New status for the conversation"),
        hold_until: z
          .string()
          .optional()
          .describe('ISO 8601 date when the hold ends. Only with status "on hold"'),
        assignee: z
          .string()
          .email()
          .optional()
          .describe("Email address of the staff member to assign the conversation to"),
        tags: z
          .array(z.string())
          .optional()
          .describe(
            "Replace ALL of the conversation's tags with this list. To keep the existing tags, use add_tags or remove_tags instead"
          ),
        add_tags: z.array(z.string()).optional().describe("Tags to add, keeping the others"),
        remove_tags: z
          .array(z.string())
          .optional()
          .describe("Tags to remove, keeping the others"),
      },
      annotations: UPDATE,
    },
    ({ slug, ...changes }) =>
      respond("updating conversation", async () => {
        const c = await applyUpdate(client, slug, changes);
        return [
          `Conversation [${slug}] updated:`,
          `  Status: ${statusLabel(c.status)}${c.hold_until ? ` until ${formatDate(c.hold_until)}` : ""}`,
          `  Assignee: ${c.assignee?.name ?? "Unassigned"}`,
          `  Tags: ${c.tag_list?.length ? c.tag_list.join(", ") : "(none)"}`,
        ].join("\n");
      })
  );

  server.registerTool(
    "update_conversations",
    {
      description:
        "Set the same status and/or add or remove the same tags on several conversations at once, e.g. to archive a batch. Reports each conversation's result; some can fail while others succeed.",
      inputSchema: {
        slugs: z.array(slugSchema).min(1).max(50).describe("Conversation slugs, up to 50"),
        status: statusSchema.optional().describe("New status for all of them"),
        add_tags: z.array(z.string()).optional().describe("Tags to add, keeping the others"),
        remove_tags: z
          .array(z.string())
          .optional()
          .describe("Tags to remove, keeping the others"),
      },
      annotations: UPDATE,
    },
    ({ slugs, status, add_tags, remove_tags }) =>
      respond("updating conversations", async () => {
        if (!status && !add_tags?.length && !remove_tags?.length) {
          throw new Error("Nothing to update: give a status or tags.");
        }
        const unique = [...new Set(slugs)];
        let failed = 0;
        const lines = await Promise.all(
          unique.map(async (slug) => {
            try {
              const c = await applyUpdate(client, slug, { status, add_tags, remove_tags });
              return `  [${slug}] ${statusLabel(c.status)} | Tags: ${c.tag_list?.join(", ") || "(none)"}`;
            } catch (error) {
              failed++;
              return `  [${slug}] FAILED: ${errorMessage(error)}`;
            }
          })
        );
        return [`Updated ${unique.length - failed} of ${unique.length} conversations:`, ...lines].join("\n");
      })
  );
}
