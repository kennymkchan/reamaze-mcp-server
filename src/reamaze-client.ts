import type {
  ConversationFilter,
  ReamazeConversationListResponse,
  ReamazeConversation,
  ReamazeMessageListResponse,
  ReamazeMessage,
  ReamazeContactListResponse,
  ReamazeContact,
  ReamazeNote,
  ReamazeResponseTemplate,
  ReamazeChannel,
  ReamazePerson,
  ReportName,
} from "./types.js";

const TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_WAIT_MS = 20_000;
const MAX_CONCURRENT = 5; // batch tools fan out; stay clear of the rate limit

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface ListConversationsOptions {
  filter?: ConversationFilter;
  page?: number;
  channel?: string;
  email?: string;
  tags?: string[];
  sort?: "updated" | "changed";
  startDate?: string;
  endDate?: string;
}

export interface ListMessagesOptions {
  from?: "customer" | "staff";
  startDate?: string;
  endDate?: string;
  sentBy?: string;
  channel?: string;
  tags?: string[];
  page?: number;
}

/** Explains the failures an agent can act on. */
function errorHint(status: number): string {
  if (status === 401) return " Check REAMAZE_EMAIL and REAMAZE_API_TOKEN.";
  if (status === 402) return " This Reamaze plan does not include that feature.";
  if (status === 403) return " This Reamaze user does not have permission for that.";
  if (status === 404) return " Not found: check the slug or email address.";
  return "";
}

export interface ConversationUpdates {
  status?: number;
  assignee?: string;
  tag_list?: string[];
  hold_until?: string;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT";
  body?: Record<string, unknown>;
  params?: Record<string, string>;
}

export class ReamazeClient {
  private baseUrl: string;
  private authHeader: string;
  private active = 0;
  private waiting: Array<() => void> = [];

  constructor() {
    const brand = process.env.REAMAZE_BRAND;
    const email = process.env.REAMAZE_EMAIL;
    const token = process.env.REAMAZE_API_TOKEN;

    if (!brand || !email || !token) {
      throw new Error(
        "Missing required env vars: REAMAZE_BRAND, REAMAZE_EMAIL, REAMAZE_API_TOKEN"
      );
    }

    this.baseUrl = `https://${brand}.reamaze.io/api/v1`;
    this.authHeader =
      "Basic " + Buffer.from(`${email}:${token}`).toString("base64");
  }

  /** Runs fn once one of the MAX_CONCURRENT slots is free. */
  private async limit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < MAX_CONCURRENT) this.active++;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await fn();
    } finally {
      // Hand the slot straight to the next in line, if there is one.
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.limit(() => this.send<T>(path, options));
  }

  private async send<T>(
    path: string,
    options: RequestOptions
  ): Promise<T> {
    const { method = "GET", body, params } = options;
    const query = params ? `?${new URLSearchParams(params)}` : "";
    const url = `${this.baseUrl}${path}${query}`;

    // A POST that dies midway may already have reached the customer, so only
    // GET and PUT are retried on failure. A 429 was refused outright, so any
    // method can be retried after one.
    const repeatable = method !== "POST";
    const uncertain = repeatable
      ? ""
      : " This may still have gone through: check Reamaze before trying again.";

    for (let attempt = 1; ; attempt++) {
      const canRetry = attempt < MAX_ATTEMPTS;
      let response: Response;
      let text: string;
      try {
        response = await fetch(url, {
          method,
          headers: {
            Authorization: this.authHeader,
            Accept: "application/json",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        if (repeatable && canRetry) {
          await sleep(500 * attempt);
          continue;
        }
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Could not reach Reamaze: ${reason}.${uncertain}`);
      }

      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After"));
        const wait = seconds > 0 ? seconds * 1000 : 2000 * attempt;
        if (canRetry && wait <= MAX_RETRY_WAIT_MS) {
          await sleep(wait);
          continue;
        }
        throw new Error(
          `Rate limited by Reamaze, nothing was changed. Try again in ${Math.ceil(wait / 1000)} seconds.`
        );
      }

      if (response.status >= 500) {
        if (repeatable && canRetry) {
          await sleep(500 * attempt);
          continue;
        }
        throw new Error(
          `Reamaze API error ${response.status}: ${text.slice(0, 500)}.${uncertain}`
        );
      }

      if (!response.ok) {
        throw new Error(
          `Reamaze API error ${response.status}: ${text.slice(0, 500) || response.statusText}.${errorHint(response.status)}`
        );
      }

      try {
        return (text ? JSON.parse(text) : {}) as T;
      } catch {
        throw new Error(
          `Reamaze returned a response that is not JSON.${uncertain}`
        );
      }
    }
  }

  async listConversations(
    options: ListConversationsOptions = {}
  ): Promise<ReamazeConversationListResponse> {
    const { filter = "all", page = 1, channel, email, tags, sort, startDate, endDate } = options;
    const params: Record<string, string> = { page: String(page) };

    // With no filter param Reamaze leaves archived conversations out. Its own
    // "all" includes them, which this server calls "everything".
    if (filter === "everything") params.filter = "all";
    else if (filter !== "all") params.filter = filter;

    if (channel) params.category = channel;
    if (email) params.for = email;
    if (tags?.length) params.tag = tags.join(",");
    if (sort) params.sort = sort;
    if (startDate) params.start_date = startDate;
    if (endDate) params.end_date = endDate;

    return this.request("/conversations", { params });
  }

  async getConversation(slug: string): Promise<ReamazeConversation> {
    return this.request(`/conversations/${encodeURIComponent(slug)}`);
  }

  /**
   * Messages oldest first. The API pages them newest first, 30 at a time.
   * With `last` set, stops once that many are fetched, so there can be more
   * than `last` but never fewer unless the thread is shorter.
   */
  async getConversationMessages(
    slug: string,
    options: { last?: number; includeOriginal?: boolean } = {}
  ): Promise<{ messages: ReamazeMessage[]; total: number }> {
    const { last = Infinity, includeOriginal } = options;
    const fetchPage = (page: number) =>
      this.request<ReamazeMessageListResponse>(
        `/conversations/${encodeURIComponent(slug)}/messages`,
        {
          params: {
            page: String(page),
            ...(includeOriginal ? { include: "original_body" } : {}),
          },
        }
      );

    const first = await fetchPage(1);
    const messages = [...first.messages];
    const pageCount = first.page_count ?? 1;
    for (let page = 2; page <= pageCount && messages.length < last; page++) {
      messages.push(...(await fetchPage(page)).messages);
    }

    messages.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    return { messages, total: first.total_count ?? messages.length };
  }

  async listMessages(
    options: ListMessagesOptions
  ): Promise<ReamazeMessageListResponse> {
    const { from, startDate, endDate, sentBy, channel, tags, page = 1 } = options;
    const params: Record<string, string> = { page: String(page) };
    if (from) params.filter = from;
    if (startDate) params.start_date = startDate;
    if (endDate) params.end_date = endDate;
    if (sentBy) params.sent_by = sentBy;
    if (channel) params.category = channel;
    if (tags?.length) params.tag = tags.join(",");
    return this.request("/messages", { params });
  }

  /** Returns when the message was created, if Reamaze says. */
  async createMessage(
    slug: string,
    body: string,
    internal: boolean = false
  ): Promise<string | undefined> {
    const data = await this.request<{
      created_at?: string;
      message?: { created_at?: string };
    }>(`/conversations/${encodeURIComponent(slug)}/messages`, {
      method: "POST",
      body: { message: { body, visibility: internal ? 1 : 0 } },
    });
    return data.message?.created_at ?? data.created_at;
  }

  async updateConversation(
    slug: string,
    updates: ConversationUpdates
  ): Promise<ReamazeConversation> {
    const { assignee, ...rest } = updates;
    return this.request(`/conversations/${encodeURIComponent(slug)}`, {
      method: "PUT",
      body: {
        conversation: {
          ...rest,
          ...(assignee ? { assignee: { email: assignee } } : {}),
        },
      },
    });
  }

  async searchContacts(
    query: string,
    page: number = 1
  ): Promise<ReamazeContactListResponse> {
    return this.request("/contacts", {
      params: { q: query, page: String(page) },
    });
  }

  async getContact(email: string): Promise<ReamazeContact> {
    return this.request(`/contacts/${encodeURIComponent(email)}`);
  }

  /** The endpoint returns every template at once, with no paging. */
  async listResponseTemplates(): Promise<ReamazeResponseTemplate[]> {
    const data = await this.request<{
      response_templates: ReamazeResponseTemplate[];
    }>("/response_templates");
    return data.response_templates;
  }

  async addNote(email: string, body: string): Promise<ReamazeNote> {
    const data = await this.request<{ note?: ReamazeNote } & ReamazeNote>(
      `/contacts/${encodeURIComponent(email)}/notes`,
      { method: "POST", body: { note: { body } } }
    );
    return data.note ?? data;
  }

  async listChannels(): Promise<ReamazeChannel[]> {
    return (await this.request<{ channels: ReamazeChannel[] }>("/channels")).channels;
  }

  async listStaff(): Promise<ReamazePerson[]> {
    return (await this.request<{ staff: ReamazePerson[] }>("/staff")).staff;
  }

  async getReport(
    report: ReportName,
    startDate?: string,
    endDate?: string
  ): Promise<Record<string, unknown>> {
    const params: Record<string, string> = {};
    if (startDate) params.start_date = startDate;
    if (endDate) params.end_date = endDate;
    return this.request(`/reports/${report}`, { params });
  }
}
