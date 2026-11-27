import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { MockLanguageModelV4 } from "ai/test";
import type { GoogleEndpoints } from "../src/gmail/oauth.js";
import type { Triage } from "../src/triage/triage.js";

// Stand-ins for Google (OAuth and Gmail) and for Linear, over real HTTP, so
// the code under test makes the same requests it makes in production.

async function listen(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>) {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      Promise.resolve(handler(req, res, body)).catch((error: unknown) => {
        res.statusCode = 500;
        res.end(String(error));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(value));
};

export interface FakeEmail {
  from: string;
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
  labels?: string[];
}

interface Stored {
  id: string;
  threadId: string;
  historyId: number;
  internalDate: number;
  labelIds: string[];
  email: FakeEmail;
}

export async function fakeGoogle(account = "franco@example.com") {
  const messages: Stored[] = [];
  let historyId = 1000;
  /** History older than this is gone, as Gmail's is after about a week. */
  let oldestHistory = 0;
  let challenge: string | undefined;
  let refreshWorks = true;
  let grantedScope = "https://www.googleapis.com/auth/gmail.readonly";
  const requests: string[] = [];

  const encode = (text: string) => Buffer.from(text, "utf8").toString("base64url");
  const asGmail = (stored: Stored) => {
    const headers = Object.entries({ From: stored.email.from, To: account, Subject: stored.email.subject, ...stored.email.headers }).map(
      ([name, value]) => ({ name, value }),
    );
    const parts = [
      ...(stored.email.text !== undefined ? [{ mimeType: "text/plain", body: { data: encode(stored.email.text) } }] : []),
      ...(stored.email.html !== undefined ? [{ mimeType: "text/html", body: { data: encode(stored.email.html) } }] : []),
    ];
    return {
      id: stored.id,
      threadId: stored.threadId,
      labelIds: stored.labelIds,
      internalDate: String(stored.internalDate),
      historyId: String(stored.historyId),
      snippet: (stored.email.text ?? "").slice(0, 80),
      payload: { mimeType: "multipart/alternative", headers, parts },
    };
  };

  const server = await listen((req, res, body) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    requests.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        const verifier = form.get("code_verifier") ?? "";
        const hashed = createHash("sha256").update(verifier).digest("base64url");
        if (hashed !== challenge) return json(res, 400, { error: "invalid_grant", error_description: "PKCE verifier mismatch" });
        return json(res, 200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: grantedScope });
      }
      if (form.get("grant_type") === "refresh_token") {
        if (!refreshWorks || form.get("refresh_token") !== "rt-1") return json(res, 400, { error: "invalid_grant" });
        return json(res, 200, { access_token: "at-2", expires_in: 3600, scope: grantedScope });
      }
      return json(res, 400, { error: "unsupported_grant_type" });
    }
    if (!url.pathname.startsWith("/gmail/v1/users/me")) return json(res, 404, {});
    if (!/^Bearer at-\d$/.test(req.headers.authorization ?? "")) return json(res, 401, { error: "unauthenticated" });
    const path = url.pathname.slice("/gmail/v1/users/me".length);
    if (path === "/profile") return json(res, 200, { emailAddress: account, historyId: String(historyId) });
    if (path === "/watch") return json(res, 200, { historyId: String(historyId), expiration: String(Date.now() + 7 * 86_400_000) });
    if (path === "/history") {
      const start = Number(url.searchParams.get("startHistoryId"));
      if (start < oldestHistory) return json(res, 404, { error: { code: 404, message: "Requested entity was not found." } });
      // One message per page, to exercise paging.
      const after = messages.filter((stored) => stored.historyId > start && stored.labelIds.includes("INBOX"));
      const offset = Number(url.searchParams.get("pageToken") ?? 0);
      const page = after.slice(offset, offset + 1);
      return json(res, 200, {
        history: page.map((stored) => ({ messagesAdded: [{ message: { id: stored.id, threadId: stored.threadId, labelIds: stored.labelIds } }] })),
        historyId: String(historyId),
        ...(offset + 1 < after.length ? { nextPageToken: String(offset + 1) } : {}),
      });
    }
    if (path === "/messages") {
      return json(res, 200, { messages: messages.filter((stored) => stored.labelIds.includes("INBOX")).map((stored) => ({ id: stored.id, threadId: stored.threadId })) });
    }
    const one = /^\/messages\/([^/]+)$/.exec(path);
    if (one) {
      const stored = messages.find((candidate) => candidate.id === decodeURIComponent(one[1] ?? ""));
      return stored ? json(res, 200, asGmail(stored)) : json(res, 404, {});
    }
    return json(res, 404, {});
  });

  const endpoints: GoogleEndpoints = { auth: `${server.url}/auth`, token: `${server.url}/token`, gmail: `${server.url}/gmail/v1/users/me` };
  return {
    endpoints,
    account,
    requests,
    close: server.close,
    /** The consent screen's half: what the browser would send Google. */
    consent(authorizationUrl: string) {
      const url = new URL(authorizationUrl);
      challenge = url.searchParams.get("code_challenge") ?? undefined;
      return { code: "code-1", state: url.searchParams.get("state") ?? "", params: url.searchParams };
    },
    deliver(email: FakeEmail): string {
      historyId += 1;
      const id = `m${messages.length + 1}`;
      messages.push({ id, threadId: `t${messages.length + 1}`, historyId, internalDate: Date.UTC(2026, 10, 27, 15, messages.length), labelIds: email.labels ?? ["INBOX", "UNREAD"], email });
      return id;
    },
    forgetHistory() {
      oldestHistory = historyId + 1;
    },
    revokeRefresh() {
      refreshWorks = false;
    },
    grant(scope: string) {
      grantedScope = scope;
    },
  };
}

export async function fakeLinear() {
  const issues = new Map<string, { id: string; identifier: string; url: string; title: string; description: string; priority: number; dueDate?: string }>();
  let loseNextAnswer = false;
  let down = false;
  const team = { id: "team-eng", key: "ENG", name: "Engineering" };
  const server = await listen((req, res, body) => {
    if (req.headers.authorization !== "lin_api_test") return json(res, 401, { errors: [{ message: "Authentication required" }] });
    const { query, variables } = JSON.parse(body) as { query: string; variables: Record<string, unknown> };
    if (query.includes("teams(")) return json(res, 200, { data: { teams: { nodes: variables.key === team.key ? [team] : [] } } });
    if (query.includes("issue(id:")) {
      const found = issues.get(String(variables.id));
      return found ? json(res, 200, { data: { issue: { id: found.id, identifier: found.identifier, url: found.url } } }) : json(res, 200, { errors: [{ message: "Entity not found: Issue" }], data: { issue: null } });
    }
    if (query.includes("issueCreate")) {
      if (down) return json(res, 503, { errors: [{ message: "Service unavailable" }] });
      const input = variables.input as { id: string; teamId: string; title: string; description: string; priority: number; dueDate?: string };
      if (issues.has(input.id)) return json(res, 200, { errors: [{ message: "Argument Validation Error: id already exists" }] });
      const identifier = `ENG-${issues.size + 1}`;
      issues.set(input.id, { ...input, identifier, url: `https://linear.app/acme/issue/${identifier}` });
      if (loseNextAnswer) {
        // Created, but the answer never arrives: the client's request fails.
        loseNextAnswer = false;
        req.socket.destroy();
        return;
      }
      return json(res, 200, { data: { issueCreate: { success: true, issue: { id: input.id, identifier, url: `https://linear.app/acme/issue/${identifier}` } } } });
    }
    return json(res, 400, { errors: [{ message: "Unknown operation" }] });
  });
  return {
    url: `${server.url}/graphql`,
    team,
    issues,
    close: server.close,
    loseNextAnswer() {
      loseNextAnswer = true;
    },
    setDown(value: boolean) {
      down = value;
    },
  };
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A model that answers each email with the triage `decide` returns for its prompt. */
export function scriptedModel(decide: (prompt: string) => Triage) {
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const prompt = JSON.stringify(options.prompt);
      prompts.push(prompt);
      return {
        content: [{ type: "text", text: JSON.stringify(decide(prompt)) }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, prompts };
}

export const notActionable = (reason = "It only informs."): Triage => ({
  actionable: false,
  category: "fyi",
  title: "",
  summary: "",
  priority: 0,
  dueDate: null,
  confidence: 0.9,
  reason,
});
