// Runs the built server against a fake Reamaze API. Nothing here goes online.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

Object.assign(process.env, {
  REAMAZE_BRAND: "acme",
  REAMAZE_EMAIL: "agent@example.com",
  REAMAZE_API_TOKEN: "token",
  REAMAZE_TIMEZONE: "America/Toronto",
});
const { createServer } = await import("../build/server.js");
const { ReamazeClient } = await import("../build/reamaze-client.js");
const { htmlToText } = await import("../build/format.js");

let calls;
let respondWith;
beforeEach(() => {
  calls = [];
  respondWith = () => ({});
});
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const call = {
    method: init.method,
    path: url.pathname.replace("/api/v1", ""),
    params: Object.fromEntries(url.searchParams),
    body: init.body && JSON.parse(init.body),
  };
  calls.push(call);
  const result = await respondWith(call);
  return result instanceof Response ? result : Response.json(result);
};

async function connect(options) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([createServer(new ReamazeClient(), options).connect(a), client.connect(b)]);
  return client;
}
const mcp = await connect();
async function call(name, args = {}) {
  const result = await mcp.callTool({ name, arguments: args });
  return { text: result.content[0].text, isError: Boolean(result.isError) };
}

const conversation = (over = {}) => ({
  slug: "late-order",
  subject: "Late order",
  status: 0,
  created_at: "2026-01-05T15:00:00Z",
  updated_at: "2026-01-05T15:00:00Z",
  hold_until: null,
  author: { name: "Sam", email: "sam@example.com", data: null },
  assignee: null,
  tag_list: ["VIP", "late"],
  last_customer_message: { body: "Where is it?", created_at: "2026-01-05T15:00:00Z" },
  message_count: 1,
  ...over,
});
const message = (n, over = {}) => ({
  body: `message ${n}`,
  created_at: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
  visibility: 0,
  user: { name: "Sam", email: "sam@example.com", "staff?": false },
  attachments: [],
  ...over,
});
const list = (conversations) => ({ conversations, page_count: 1, total_count: conversations.length });
/** Serves one conversation whose messages are paged newest first, like the API. */
const thread = (messages, conv = conversation()) => ({ path, params }) => {
  if (!path.endsWith("/messages")) return conv;
  const page = Number(params.page ?? 1);
  return {
    messages: [...messages].reverse().slice((page - 1) * 30, page * 30),
    page_count: Math.ceil(messages.length / 30),
    total_count: messages.length,
  };
};

test('"all" leaves archived out, "everything" and an email search include them', async () => {
  respondWith = () => list([]);
  await call("list_conversations");
  await call("list_conversations", { filter: "everything" });
  await call("list_conversations", { email: "sam@example.com" });
  await call("list_conversations", { email: "sam@example.com", filter: "open" });
  assert.deepEqual(calls.map((c) => c.params.filter), [undefined, "all", "all", "open"]);
  assert.equal(calls[2].params.for, "sam@example.com");
});

test("list survives missing authors and shows the last customer message", async () => {
  respondWith = () => list([conversation(), conversation({ author: null, last_customer_message: null })]);
  const { text, isError } = await call("list_conversations");
  assert.equal(isError, false);
  assert.match(text, /Last customer message \(Mon, Jan 5, 2026.*EST\): Where is it\?/);
});

test("reads every page of a long thread, oldest first", async () => {
  respondWith = thread(Array.from({ length: 65 }, (_, i) => message(i)));
  const { text } = await call("get_conversation", { slug: "late-order" });
  const seen = [...text.matchAll(/^message (\d+)$/gm)].map((m) => Number(m[1]));
  assert.deepEqual(seen, Array.from({ length: 65 }, (_, i) => i));
});

test("last limits both the messages shown and the pages fetched", async () => {
  respondWith = thread(Array.from({ length: 65 }, (_, i) => message(i)));
  const { text } = await call("get_conversation", { slug: "late-order", last: 2 });
  assert.deepEqual(text.match(/^message \d+$/gm), ["message 63", "message 64"]);
  assert.match(text, /latest 2 of 65/);
  assert.equal(calls.length, 2);
});

test("last reply skips notes and autoresponders, even ones that fill the window", async () => {
  respondWith = thread([
    message(1, { user: { name: "Agent", "staff?": true } }),
    message(2),
    message(3, { user: { name: "System User", "staff?": false } }),
    message(4, { visibility: 1, user: { name: "Agent", "staff?": true } }),
  ]);
  const { text } = await call("get_conversation", { slug: "late-order", last: 1 });
  assert.match(text, /Last reply from:\*\* customer \(no staff reply since\)/);
});

test("batch read reports a bad slug without losing the rest, and marks cut text", async () => {
  const ok = thread([message(1, { body: "x".repeat(5000) })]);
  respondWith = (c) =>
    c.path.includes("missing") ? new Response("", { status: 404 }) : ok(c);
  const { text, isError } = await call("get_conversations", { slugs: ["late-order", "missing"] });
  assert.equal(isError, false);
  assert.match(text, /Cut: 3000 more characters/);
  assert.match(text, /# \[missing\]\nCould not be read: .*404/);
});

test("batch read leaves out automated messages and says so", async () => {
  respondWith = thread([
    message(1),
    message(2, { body: "We got your email", user: { name: "System User", "staff?": false } }),
  ]);
  const { text } = await call("get_conversations", { slugs: ["late-order"], last: 1 });
  assert.match(text, /message 1/);
  assert.match(text, /1 automated not shown/);
  assert.doesNotMatch(text, /We got your email/);
});

test("batch work never exceeds five requests at once", async () => {
  let active = 0;
  let peak = 0;
  const serve = thread([message(1)]);
  respondWith = async (c) => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return serve(c);
  };
  await call("get_conversations", { slugs: Array.from({ length: 20 }, (_, i) => `t${i}`) });
  assert.equal(calls.length, 40);
  assert.equal(peak, 5);
});

test("add_tags and remove_tags keep the other tags", async () => {
  respondWith = ({ method, body }) =>
    method === "PUT" ? conversation(body.conversation) : conversation();
  await call("update_conversation", { slug: "late-order", add_tags: ["vip", "refund"], remove_tags: ["Late"] });
  assert.deepEqual(calls.at(-1).body.conversation, { tag_list: ["VIP", "refund"] });
});

test("assignee is sent as the hash the API documents", async () => {
  respondWith = () => conversation();
  await call("update_conversation", { slug: "late-order", assignee: "a@example.com" });
  assert.deepEqual(calls[0].body, { conversation: { assignee: { email: "a@example.com" } } });
});

test("bad updates are refused before any request", async () => {
  for (const args of [{}, { tags: ["a"], add_tags: ["b"] }, { hold_until: "2026-02-01" }]) {
    assert.equal((await call("update_conversation", { slug: "x", ...args })).isError, true);
  }
  assert.equal(calls.length, 0);
});

test("bulk update reports partial failure", async () => {
  respondWith = ({ path }) =>
    path.endsWith("/b") ? new Response("no", { status: 422 }) : conversation({ status: 4 });
  const { text } = await call("update_conversations", { slugs: ["a", "b"], status: "archived" });
  assert.match(text, /Updated 1 of 2/);
  assert.match(text, /\[b\] FAILED/);
});

test("a failed send is not retried and warns that it may have gone out", async () => {
  respondWith = () => new Response("oops", { status: 502 });
  const { text, isError } = await call("reply_to_conversation", { slug: "x", body: "Hi" });
  assert.equal(isError, true);
  assert.equal(calls.length, 1);
  assert.match(text, /may still have gone through/);
});

test("a send refused with 429 is retried", async () => {
  respondWith = () =>
    calls.length === 1
      ? new Response("", { status: 429, headers: { "Retry-After": "0.01" } })
      : { message: { created_at: "2026-01-05T15:00:00Z" } };
  const { isError } = await call("reply_to_conversation", { slug: "x", body: "Hi" });
  assert.equal(isError, false);
  assert.equal(calls.length, 2);
});

test("a status failure after sending does not look like a failed send", async () => {
  respondWith = ({ method }) =>
    method === "POST" ? { created_at: "2026-01-05T15:00:00Z" } : new Response("", { status: 422 });
  const { text, isError } = await call("reply_to_conversation", { slug: "x", body: "Hi", then_status: "archived" });
  assert.equal(isError, false);
  assert.match(text, /Do NOT send the message again/);
});

test("contacts with no data or notes are readable", async () => {
  respondWith = () => ({ name: "Sam", email: null, data: null, notes: null, created_at: null });
  const { text, isError } = await call("get_contact", { email: "sam@example.com" });
  assert.equal(isError, false);
  assert.match(text, /Custom Data:\*\* None/);
});

test("templates are matched on body as well as name", async () => {
  respondWith = () => ({
    response_templates: [
      { id: 1, name: "Money back", body: "Your refund is on the way" },
      { id: 2, name: "Hello", body: "Hi" },
    ],
  });
  const { text } = await call("list_response_templates", { query: "REFUND" });
  assert.match(text, /Found 1 template/);
  assert.match(text, /Money back/);
});

test("read-only mode has no tool that writes", async () => {
  const { tools } = await (await connect({ readOnly: true })).listTools();
  assert.ok(tools.length > 0);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
});

test("htmlToText keeps text and decodes entities once", () => {
  assert.equal(
    htmlToText("<style>p{}</style><p>Tom &amp; Jo&#39;s</p><div>1 &amp;lt; 2<br>End</div>"),
    "Tom & Jo's\n1 &lt; 2\nEnd"
  );
});

test("a mistyped time zone stops the server at startup with a clear message", () => {
  const entry = fileURLToPath(new URL("../build/index.js", import.meta.url));
  const { status, stderr } = spawnSync(process.execPath, [entry], {
    env: { ...process.env, REAMAZE_TIMEZONE: "America/Tronto" },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(status, 1);
  assert.match(stderr, /not a known time zone: "America\/Tronto"/);
});
