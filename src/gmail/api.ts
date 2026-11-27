import { GOOGLE } from "./oauth.js";

/**
 * The few Gmail REST calls mailroom makes, over fetch. A failure throws; the
 * job that made the call is retried by the queue, with backoff, so a 429 or a
 * 503 is waited out instead of hammered.
 */

/** The history ID mailroom kept is too old for Gmail to answer from. Gmail
 *  keeps history for about a week, sometimes for only hours. */
export class HistoryGone extends Error {}

export class GmailError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  historyId?: string;
  payload?: GmailPart;
}

export interface HistoryPage {
  history?: { messagesAdded?: { message: { id: string; threadId: string; labelIds?: string[] } }[] }[];
  historyId: string;
  nextPageToken?: string;
}

export interface Gmail {
  profile(): Promise<{ emailAddress: string; historyId: string }>;
  watch(topicName: string): Promise<{ historyId: string; expiration: string }>;
  history(startHistoryId: string, pageToken?: string): Promise<HistoryPage>;
  list(query: string, pageToken?: string): Promise<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>;
  message(id: string): Promise<GmailMessage>;
}

export function gmailClient(accessToken: () => Promise<string>, base = GOOGLE.gmail): Gmail {
  async function call<T>(path: string, init: { method?: string; query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    const url = new URL(`${base}${path}`);
    if (init.query) url.search = new URLSearchParams(init.query).toString();
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new GmailError(response.status, `Gmail answered ${response.status} to ${path}: ${detail.slice(0, 300)}`);
    }
    return (await response.json()) as T;
  }

  return {
    profile: () => call("/profile"),
    watch: (topicName) => call("/watch", { method: "POST", body: { topicName, labelIds: ["INBOX"], labelFilterBehavior: "include" } }),
    async history(startHistoryId, pageToken) {
      try {
        return await call<HistoryPage>("/history", {
          query: {
            startHistoryId,
            historyTypes: "messageAdded",
            labelId: "INBOX",
            ...(pageToken ? { pageToken } : {}),
          },
        });
      } catch (error) {
        if (error instanceof GmailError && error.status === 404) throw new HistoryGone(error.message);
        throw error;
      }
    },
    list: (query, pageToken) => call("/messages", { query: { q: query, maxResults: "100", ...(pageToken ? { pageToken } : {}) } }),
    message: (id) => call(`/messages/${encodeURIComponent(id)}`, { query: { format: "full" } }),
  };
}
