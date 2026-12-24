import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  describeLastReply,
  formatConversationSummary,
  formatData,
  formatDate,
  formatMessage,
  formatPerson,
  isAutomated,
  statusLabel,
} from "../format.js";
import type { ReamazeClient } from "../reamaze-client.js";
import { CONVERSATION_FILTERS } from "../types.js";
import { READ_ONLY, errorMessage, pageSchema, respond, slugSchema } from "./shared.js";

// Caps that keep multi-ticket results within an agent's tool output limit.
const BATCH_BODY_LIMIT = 2000;
const FEED_BODY_LIMIT = 1000;

const FILTER_HELP =
  '"all" is every conversation except archived ones; "everything" includes archived';

export function registerConversationReadTools(server: McpServer, client: ReamazeClient) {
  server.registerTool(
    "list_conversations",
    {
      description:
        "List Reamaze support conversations/tickets, 30 per page, with status, author, assignee, tags and a preview of the last customer message. Pass email to find one customer's whole ticket history, archived tickets included.",
      inputSchema: {
        filter: z
          .enum(CONVERSATION_FILTERS)
          .optional()
          .describe(
            `Which conversations to list. ${FILTER_HELP}. Defaults to "all", or to "everything" when email is given`
          ),
        page: pageSchema,
        include_last_reply: z
          .boolean()
          .default(false)
          .describe(
            "Also show whether staff or the customer spoke last in each conversation. Slower: one extra request per conversation"
          ),
        channel: z.string().optional().describe("Only this channel (slug from get_account_info)"),
        email: z
          .string()
          .optional()
          .describe("Only this customer's conversations (exact email address)"),
        tags: z.array(z.string()).optional().describe("Only conversations with these tags"),
        sort: z
          .enum(["updated", "changed"])
          .optional()
          .describe(
            '"updated" = latest customer update first; "changed" = latest change of any kind first'
          ),
        start_date: z
          .string()
          .optional()
          .describe("Only if the latest customer message is on or after this ISO 8601 date"),
        end_date: z
          .string()
          .optional()
          .describe("Only if the latest customer message is on or before this ISO 8601 date"),
      },
      annotations: READ_ONLY,
    },
    ({ filter, page, include_last_reply, channel, email, tags, sort, start_date, end_date }) =>
      respond("listing conversations", async () => {
        const used = filter ?? (email ? "everything" : "all");
        const data = await client.listConversations({
          filter: used,
          page,
          channel,
          email,
          tags,
          sort,
          startDate: start_date,
          endDate: end_date,
        });
        const header = `Showing ${data.conversations.length} of ${data.total_count} conversations (page ${page} of ${data.page_count}) — filter: ${used}`;
        const rows = await Promise.all(
          data.conversations.map(async (c) => {
            const summary = formatConversationSummary(c);
            if (!include_last_reply) return summary;
            // One unreadable thread should not cost the caller the whole page.
            const last = await client
              .getConversationMessages(c.slug, { last: 1 })
              .then(({ messages }) => describeLastReply(messages) ?? "no replies yet")
              .catch((error) => `could not be read (${errorMessage(error)})`);
            return `${summary}\n  Last reply from: ${last}`;
          })
        );
        return [header, ...rows].join("\n\n");
      })
  );

  server.registerTool(
    "get_conversation_count",
    {
      description: "Count conversations by filter without returning ticket data.",
      inputSchema: {
        filter: z
          .enum(CONVERSATION_FILTERS)
          .default("all")
          .describe(`Which conversations to count. ${FILTER_HELP}`),
      },
      annotations: READ_ONLY,
    },
    ({ filter }) =>
      respond("getting conversation count", async () => {
        const data = await client.listConversations({ filter });
        return `${data.total_count} conversation(s) — filter: ${filter}`;
      })
  );

  server.registerTool(
    "get_conversation",
    {
      description:
        "Get a Reamaze conversation thread, oldest message first, with who spoke last, the customer's custom data and attachment links. Returns every message unless last is set. Use this to read the ticket history before drafting a reply.",
      inputSchema: {
        slug: slugSchema,
        last: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Only the most recent N messages, for long threads"),
        include_original: z
          .boolean()
          .default(false)
          .describe(
            "Also show each email's original text. Reamaze trims signatures and quoted text, so use this when a message ends abruptly or seems to be missing details. Can be long: combine with last"
          ),
      },
      annotations: READ_ONLY,
    },
    ({ slug, last, include_original }) =>
      respond("reading conversation", async () => {
        const [c, { messages: fetched, total }] = await Promise.all([
          client.getConversation(slug),
          client.getConversationMessages(slug, { last, includeOriginal: include_original }),
        ]);
        const customerData = formatData(c.author?.data);
        const lastReply = describeLastReply(fetched);
        const messages = last ? fetched.slice(-last) : fetched;

        const header = [
          `**Subject:** ${c.subject}`,
          `**Status:** ${statusLabel(c.status)}${c.hold_until ? ` until ${formatDate(c.hold_until)}` : ""} | **Assignee:** ${c.assignee?.name ?? "Unassigned"}`,
          `**From:** ${formatPerson(c.author)}`,
          customerData ? `**Customer data:** ${customerData}` : null,
          `**Created:** ${formatDate(c.created_at)}`,
          c.tag_list?.length ? `**Tags:** ${c.tag_list.join(", ")}` : null,
          lastReply ? `**Last reply from:** ${lastReply}` : null,
          c.perma_url ? `**Link:** ${c.perma_url}` : null,
          `**Messages:** ${messages.length < total ? `latest ${messages.length} of ${total}` : total}, oldest first`,
          `---`,
        ]
          .filter(Boolean)
          .join("\n");

        return (
          header +
          "\n\n" +
          messages.map((m) => formatMessage(m, { showOriginal: include_original })).join("\n\n---\n\n")
        );
      })
  );

  server.registerTool(
    "get_conversations",
    {
      description:
        "Read the latest messages of several conversations in one call. Use this to triage or draft for a batch of tickets instead of calling get_conversation once per ticket. Automated messages are left out, and very long ones are cut and say so.",
      inputSchema: {
        slugs: z.array(slugSchema).min(1).max(20).describe("Conversation slugs, up to 20"),
        last: z
          .number()
          .int()
          .min(1)
          .max(30)
          .default(3)
          .describe("How many of the most recent messages to show for each"),
      },
      annotations: READ_ONLY,
    },
    ({ slugs, last }) =>
      respond("reading conversations", async () => {
        const threads = await Promise.all(
          [...new Set(slugs)].map(async (slug) => {
            try {
              const [c, { messages, total }] = await Promise.all([
                client.getConversation(slug),
                client.getConversationMessages(slug, { last }),
              ]);
              const written = messages.filter((m) => !isAutomated(m));
              const shown = written.slice(-last);
              const hidden = messages.length - written.length;
              const customerData = formatData(c.author?.data);
              return [
                `# [${c.slug}] ${c.subject}`,
                `Status: ${statusLabel(c.status)} | Assignee: ${c.assignee?.name ?? "Unassigned"} | From: ${formatPerson(c.author)}`,
                c.tag_list?.length ? `Tags: ${c.tag_list.join(", ")}` : null,
                customerData ? `Customer data: ${customerData}` : null,
                `Last reply from: ${describeLastReply(messages) ?? "no replies yet"}`,
                `Messages: ${shown.length < total ? `latest ${shown.length} of ${total}` : total}, oldest first${hidden ? ` (${hidden} automated not shown)` : ""}`,
                ...shown.map((m) => `\n${formatMessage(m, { maxLength: BATCH_BODY_LIMIT })}`),
              ]
                .filter(Boolean)
                .join("\n");
            } catch (error) {
              return `# [${slug}]\nCould not be read: ${errorMessage(error)}`;
            }
          })
        );
        return threads.join("\n\n=====\n\n");
      })
  );

  server.registerTool(
    "list_messages",
    {
      description:
        "List messages across all conversations, newest first, 30 per page. Use this for what has come in or gone out since a point in time, without opening each ticket. Very long messages are cut, and say so.",
      inputSchema: {
        from: z
          .enum(["customer", "staff"])
          .optional()
          .describe("Only messages written by customers, or only by staff"),
        start_date: z
          .string()
          .optional()
          .describe("Only messages sent on or after this ISO 8601 date or time"),
        end_date: z
          .string()
          .optional()
          .describe("Only messages sent on or before this ISO 8601 date or time"),
        sent_by: z.string().optional().describe("Only messages from this email address"),
        channel: z.string().optional().describe("Only this channel (slug from get_account_info)"),
        tags: z
          .array(z.string())
          .optional()
          .describe("Only messages in conversations with these tags"),
        page: pageSchema,
      },
      annotations: READ_ONLY,
    },
    ({ from, start_date, end_date, sent_by, channel, tags, page }) =>
      respond("listing messages", async () => {
        const data = await client.listMessages({
          from,
          startDate: start_date,
          endDate: end_date,
          sentBy: sent_by,
          channel,
          tags,
          page,
        });
        const header = `Showing ${data.messages.length} of ${data.total_count} messages (page ${page} of ${data.page_count}), newest first`;
        const rows = data.messages.map(
          (m) =>
            `**[${m.conversation?.slug ?? "unknown"}]** ${m.conversation?.subject ?? ""}\n${formatMessage(m, { maxLength: FEED_BODY_LIMIT })}`
        );
        return [header, ...rows].join("\n\n---\n\n");
      })
  );
}
