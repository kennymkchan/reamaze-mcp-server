# Reamaze MCP Server

> **Disclaimer:** This project is not affiliated with, endorsed by, or officially connected to [Reamaze](https://www.reamaze.com/) in any way. I built this because I thought it would be useful for integrating Reamaze with AI-powered workflows, and figured others might find it handy too.

An MCP (Model Context Protocol) server that connects Claude Code to the [Reamaze](https://www.reamaze.com/) customer support platform. Built for agents: batch reads, bulk updates, whole threads, and safeguards around anything a customer will see.

## Prerequisites

- Node.js 18+
- A Reamaze account with API access
- Claude Code CLI

## Setup

### 1. Clone and build

```bash
git clone https://github.com/kennymkchan/reamaze-mcp-server.git
cd reamaze-mcp-server
npm install
npm run build
```

### 2. Get your Reamaze API credentials

- **Brand**: Your Reamaze subdomain (e.g. if your dashboard is `acme.reamaze.com`, the brand is `acme`)
- **Email**: The email address of a staff user with API access
- **API Token**: Found in Reamaze under Settings > API > API Token

### 3. Register the MCP server with Claude Code

Run the following command, replacing the placeholder values with your actual credentials:

```bash
claude mcp add reamaze \
  -e REAMAZE_BRAND=yourbrand \
  -e REAMAZE_EMAIL=you@example.com \
  -e REAMAZE_API_TOKEN=your_api_token_here \
  -- node /absolute/path/to/reamaze-mcp-server/build/index.js
```

This stores the server config (including env vars) in `~/.claude.json`. Credentials are never committed to the repo.

## Use Cases

### Customer support with Shopify order lookups

If you run a Shopify store, you can pair this server with the [Shopify MCP server](https://github.com/shopify/dev-mcp) to give Claude full context when replying to customer emails. A typical workflow looks like:

1. List open Reamaze tickets to see what needs attention
2. Read a customer's conversation thread
3. Look up their order in Shopify (by order number, email, etc.) to check fulfillment status, tracking info, or payment details
4. Draft a reply with accurate, order-specific information
5. Send the reply after you approve it

This turns Claude Code into an AI-assisted support agent that can cross-reference real order data before responding -- no copy-pasting between tabs.

### Other ideas

- **Triage and tagging** -- Scan incoming tickets, update statuses, and apply tags to keep your queue organized
- **Canned response lookup** -- Search your Reamaze templates to find the right starting point for a reply
- **Internal notes** -- Add staff-only notes to contacts or conversations for context that customers don't see
- **Bulk operations** -- Work through a backlog of tickets in a single session, archiving resolved conversations as you go

## Available Tools

**Read**

| Tool | Description |
|---|---|
| `list_conversations` | List tickets by filter, customer email, tags, channel or date. Can show whether staff or the customer spoke last |
| `get_conversation_count` | Count conversations by filter |
| `get_conversation` | Read a full thread, oldest message first, with customer data and attachment links |
| `get_conversations` | Read the latest messages of up to 20 tickets in one call |
| `list_messages` | List messages across all tickets, e.g. everything customers sent since this morning |
| `search_contacts` | Search contacts by name or email |
| `get_contact` | Get a contact's details, notes and custom data |
| `list_response_templates` | List canned responses, optionally filtered by keyword |
| `get_account_info` | List channels and staff |
| `get_report` | Volume, response time, channel, staff and tag reports (some depend on your Reamaze plan) |

**Write**

| Tool | Description |
|---|---|
| `reply_to_conversation` | Send a reply or internal note, and optionally set the ticket's status afterwards |
| `update_conversation` | Change a ticket's status, hold date, assignee or tags |
| `update_conversations` | Change the status or tags of up to 50 tickets at once |
| `add_note` | Add an internal staff note to a contact |

### Conversation filters

| Filter | Includes |
|---|---|
| `all` (default) | Every conversation except archived ones |
| `everything` | Every conversation, archived included (default when searching by `email`) |
| `open`, `unassigned`, `archived` | As named |

### Behaviour worth knowing

- **Sending:** a reply that fails partway is never retried automatically, because it may already have reached the customer. The error says so.
- **Rate limits:** at most five requests run at once, and a rate-limited request waits and retries.
- **Tags:** `add_tags` and `remove_tags` keep the other tags. `tags` replaces the whole list.
- **Trimmed emails:** Reamaze strips signatures and quoted text. `get_conversation` with `include_original` shows the untrimmed email.

## Optional Settings

| Variable | Effect |
|---|---|
| `REAMAZE_READ_ONLY=true` | Leaves out every tool that sends or changes anything |
| `REAMAZE_TIMEZONE=America/Toronto` | Time zone for dates. Defaults to the computer's own |

## Upgrading from 1.x

- `get_conversation` now lists messages oldest first, and returns the whole thread instead of the newest 30 messages.
- `list_response_templates` no longer takes `page`, since the API returns every template at once.
- `REAMAZE_*` credentials and existing tool names are unchanged. Restart your MCP client after rebuilding.

## Development

```bash
npm run build   # compile to build/
npm test        # build, then run the tests against a fake API (no account needed)
```

## Project Structure

```
src/
  index.ts            # Entry point (stdio)
  server.ts           # Server setup and instructions for agents
  tools/              # Tool definitions
  reamaze-client.ts   # Reamaze REST API client: retries, limits, paging
  format.ts           # Turns API data into text
  types.ts            # TypeScript types and constants
test/
  server.test.mjs     # Tests
```
