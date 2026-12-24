// Reamaze API response types

export const STATUS_LABELS: Record<number, string> = {
  0: "Open",
  1: "Responded",
  2: "Done",
  3: "Spam",
  4: "Archived",
  5: "On Hold",
  6: "Auto-Done",
  7: "AI Agent Assigned",
  8: "AI Agent Done",
  9: "Spam (AI)",
};

export const STATUS_NAMES_TO_VALUES: Record<string, number> = {
  open: 0,
  responded: 1,
  done: 2,
  spam: 3,
  archived: 4,
  "on hold": 5,
};

// "all" is everything except archived; "everything" includes archived.
export const CONVERSATION_FILTERS = [
  "open",
  "unassigned",
  "archived",
  "all",
  "everything",
] as const;
export type ConversationFilter = (typeof CONVERSATION_FILTERS)[number];

export const REPORTS = [
  "volume",
  "response_time",
  "channel_summary",
  "staff",
  "tags",
] as const;
export type ReportName = (typeof REPORTS)[number];

export interface ReamazePerson {
  name: string | null;
  email: string | null;
  mobile?: string | null;
  display_name?: string | null;
  data?: Record<string, unknown> | null;
  "staff?"?: boolean;
}

export interface ReamazeConversation {
  slug: string;
  subject: string;
  status: number;
  created_at: string;
  updated_at: string;
  hold_until: string | null;
  perma_url?: string;
  message_count?: number;
  last_customer_message: { body: string; created_at: string } | null;
  author: ReamazePerson | null;
  assignee: ReamazePerson | null;
  tag_list: string[];
}

export interface ReamazeMessage {
  body: string | null;
  original_body?: string | null; // only with include=original_body
  created_at: string;
  visibility: number; // 0 = public, 1 = internal note, 2 = collision detected
  user: ReamazePerson | null;
  attachments: Array<{ url: string; name?: string | null }>;
  conversation?: { slug: string; subject: string }; // only in message lists
}

export interface ReamazeNote {
  body: string;
  created_at: string;
}

export interface ReamazeContact extends ReamazePerson {
  created_at: string;
  updated_at: string;
  phone?: string | null;
  notes: ReamazeNote[] | null;
}

export interface ReamazeResponseTemplate {
  id: number;
  name: string;
  body: string;
  subject: string | null;
}

export interface ReamazeChannel {
  name: string;
  slug: string;
  email: string | null;
}

// List response wrappers
interface Paged {
  page_size: number;
  page_count: number;
  total_count: number;
}

export interface ReamazeConversationListResponse extends Paged {
  conversations: ReamazeConversation[];
}

export interface ReamazeMessageListResponse extends Paged {
  messages: ReamazeMessage[];
}

export interface ReamazeContactListResponse extends Paged {
  contacts: ReamazeContact[];
}
