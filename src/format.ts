import {
  STATUS_LABELS,
  type ReamazeConversation,
  type ReamazeMessage,
  type ReamazePerson,
} from "./types.js";

/** Fails at startup, with a clear message, rather than on every formatted date. */
export function checkTimeZone(): void {
  const timeZone = process.env.REAMAZE_TIMEZONE;
  if (!timeZone) return;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error(
      `REAMAZE_TIMEZONE is not a known time zone: "${timeZone}". Use a name like America/Toronto.`
    );
  }
}

/** Dates carry the weekday and zone so they can be quoted without guessing. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "unknown";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-US", {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: process.env.REAMAZE_TIMEZONE || undefined,
  });
}

export function statusLabel(status: number): string {
  return STATUS_LABELS[status] ?? `Unknown(${status})`;
}

export function formatPerson(person: ReamazePerson | null | undefined): string {
  if (!person) return "Unknown";
  const name = person.name || person.display_name || "Unknown";
  const address = person.email || person.mobile;
  return address ? `${name} <${address}>` : name;
}

export function preview(text: string | null | undefined, max = 200): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max).trimEnd() + "..." : flat;
}

/** Contact custom data, e.g. the order count and total spent synced from Shopify. */
export function formatData(
  data: Record<string, unknown> | null | undefined
): string | null {
  const entries = Object.entries(data ?? {}).filter(
    ([key, value]) => !key.startsWith("__") && value !== null && value !== ""
  );
  if (entries.length === 0) return null;
  return entries
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`)
    .join(" | ");
}

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

/** Rough HTML to text conversion, for reading an original email body. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/\s+/g, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      if (entity[0] !== "#") return ENTITIES[entity.toLowerCase()] ?? match;
      const code = /^#x/i.test(entity)
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Reamaze posts autoresponders and workflow messages as "System User".
export const isAutomated = (m: ReamazeMessage) => m.user?.name === "System User";

function senderRole(m: ReamazeMessage): string {
  if (isAutomated(m)) return "AUTOMATED";
  return m.user?.["staff?"] ? "STAFF" : "CUSTOMER";
}

/** Who sent the last real message, ignoring internal notes and autoresponders. */
export function describeLastReply(oldestFirst: ReamazeMessage[]): string | null {
  const last = oldestFirst.filter((m) => m.visibility === 0 && !isAutomated(m)).at(-1);
  if (!last) return null;
  const who = last.user?.["staff?"]
    ? "staff"
    : "customer (no staff reply since)";
  return `${who}, ${formatDate(last.created_at)}`;
}

export function formatConversationSummary(c: ReamazeConversation): string {
  const lastCustomer = c.last_customer_message;
  return [
    `**[${c.slug}]** ${c.subject}`,
    `  Status: ${statusLabel(c.status)} | Assignee: ${c.assignee?.name ?? "Unassigned"} | Messages: ${c.message_count ?? "?"} | Updated: ${formatDate(c.updated_at)}`,
    `  From: ${formatPerson(c.author)}`,
    c.tag_list?.length ? `  Tags: ${c.tag_list.join(", ")}` : null,
    lastCustomer
      ? `  Last customer message (${formatDate(lastCustomer.created_at)}): ${preview(lastCustomer.body)}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}\n[Cut: ${text.length - max} more characters. Use get_conversation for the full text]`;
}

export function formatMessage(
  m: ReamazeMessage,
  { showOriginal = false, maxLength = Infinity } = {}
): string {
  const note = m.visibility === 1 ? " [INTERNAL NOTE]" : "";
  const parts = [
    `**${m.user?.name ?? "Unknown"}** [${senderRole(m)}] (${formatDate(m.created_at)})${note}`,
    cut(m.body ?? "", maxLength),
  ];
  if (showOriginal && m.original_body) {
    parts.push(`[Original email, untrimmed]\n${htmlToText(m.original_body)}`);
  }
  if (m.attachments?.length) {
    parts.push(
      "Attachments:\n" +
        m.attachments.map((a) => `  - ${a.name ?? "file"}: ${a.url}`).join("\n")
    );
  }
  return parts.join("\n");
}
