import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { JWTVerifyGetKey } from "jose";
import type { GuardResult } from "writegate";
import type { Config } from "../config.js";
import { event } from "../db.js";
import { gmailClient } from "../gmail/api.js";
import { authorizationUrl, exchangeCode, type GoogleEndpoints, grantedGmail, pkce } from "../gmail/oauth.js";
import { PushRejected, readNotification, verifyPush } from "../gmail/push.js";
import type { Issue } from "../linear/api.js";
import { approve, type Deps, editAndApprove, type IssueInput, reject, retry } from "../pipeline.js";
import { constantTimeEqual, encrypt, sign, unsign } from "../secret.js";
import type { Triage } from "../triage/triage.js";
import type { SlackState } from "../runtime.js";
import { Dashboard, FAVICON, Login, type PendingView, type RecentView } from "./views.js";

export interface WebOptions {
  deps: Deps;
  config: Pick<
    Config,
    | "MAILROOM_SECRET"
    | "MAILROOM_UI_TOKEN"
    | "PUBLIC_URL"
    | "GOOGLE_CLIENT_ID"
    | "GOOGLE_CLIENT_SECRET"
    | "GMAIL_MODE"
    | "GMAIL_PUSH_SERVICE_ACCOUNT"
    | "GMAIL_PUSH_AUDIENCE"
  >;
  endpoints: GoogleEndpoints;
  /** Google's signing keys in production; a local set in tests. */
  pushKeys?: JWTVerifyGetKey;
  /** Where Slack's connection stands, when Slack is a source. */
  slack?: SlackState | undefined;
}

const SESSION = "mailroom_session";
const OAUTH = "mailroom_oauth";

export function createApp(options: WebOptions): Hono {
  const { deps, config, endpoints } = options;
  const { sql, queue } = deps;
  const app = new Hono();
  const publicUrl = new URL(config.PUBLIC_URL);
  const secure = publicUrl.protocol === "https:";
  const oauthClient = {
    clientId: config.GOOGLE_CLIENT_ID,
    clientSecret: config.GOOGLE_CLIENT_SECRET,
    redirectUri: new URL("/oauth2/callback", publicUrl).toString(),
  };

  const signedIn = (cookie: string | undefined) => cookie !== undefined && unsign(cookie, config.MAILROOM_SECRET) === "owner";

  app.get("/healthz", (c) => c.text("ok\n"));

  // Open like /healthz: the sign-in page shows it before there is a session.
  app.get("/favicon.svg", (c) => {
    c.header("Cache-Control", "public, max-age=86400");
    return c.body(FAVICON, 200, { "Content-Type": "image/svg+xml" });
  });

  // Gmail's push notifications. The only route open without a session: the
  // Google-signed token stands in for one.
  app.post("/webhooks/gmail", async (c) => {
    if (config.GMAIL_MODE !== "push" || !config.GMAIL_PUSH_SERVICE_ACCOUNT) return c.text("Push is off.\n", 404);
    try {
      await verifyPush(c.req.header("authorization"), {
        audience: config.GMAIL_PUSH_AUDIENCE ?? new URL("/webhooks/gmail", publicUrl).toString(),
        serviceAccount: config.GMAIL_PUSH_SERVICE_ACCOUNT,
        ...(options.pushKeys ? { keys: options.pushKeys } : {}),
      });
      const notification = readNotification(await c.req.json().catch(() => undefined));
      const known = await sql.query("select 1 from mailroom_mailboxes where email = $1", [notification.emailAddress]);
      // Acknowledged either way: Pub/Sub retries anything else, and an
      // unknown mailbox will not become known by retrying.
      if (known.rows.length > 0) {
        await queue.enqueue("sync", { mailbox: notification.emailAddress }, { key: `sync:${notification.emailAddress}` });
      }
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof PushRejected) return c.text(`${error.message}\n`, 403);
      throw error;
    }
  });

  app.get("/login", (c) => c.html(<Login />));
  app.post("/login", async (c) => {
    const form = await c.req.parseBody();
    if (!constantTimeEqual(String(form.token ?? ""), config.MAILROOM_UI_TOKEN)) {
      return c.html(<Login error="That token is not the one in MAILROOM_UI_TOKEN." />, 401);
    }
    setCookie(c, SESSION, sign("owner", config.MAILROOM_SECRET), {
      httpOnly: true,
      // Lax, so the session survives Google's redirect back after connecting
      // Gmail. Cross-site POSTs still carry no cookie, and the Origin check
      // below refuses them anyway.
      sameSite: "Lax",
      secure,
      path: "/",
      maxAge: 30 * 86_400,
    });
    return c.redirect("/", 303);
  });

  // Everything below needs a session; every POST below must come from this
  // page, not from another site posting a form with the browser's cookie.
  app.use("*", async (c, next) => {
    if (!signedIn(getCookie(c, SESSION))) {
      return c.req.method === "GET" ? c.redirect("/login", 303) : c.text("Sign in first.\n", 401);
    }
    if (c.req.method === "POST" && c.req.header("origin") !== publicUrl.origin) {
      return c.text("This form must be sent from mailroom's own page.\n", 403);
    }
    await next();
  });

  app.get("/connect", (c) => {
    const { verifier, challenge } = pkce();
    const state = crypto.randomUUID();
    setCookie(c, OAUTH, sign(JSON.stringify({ state, verifier }), config.MAILROOM_SECRET), {
      httpOnly: true,
      // Lax, not Strict: Google's redirect back is a navigation from another site.
      sameSite: "Lax",
      secure,
      path: "/oauth2/callback",
      maxAge: 600,
    });
    return c.redirect(authorizationUrl(oauthClient, state, challenge, endpoints), 302);
  });

  app.get("/oauth2/callback", async (c) => {
    const raw = getCookie(c, OAUTH);
    deleteCookie(c, OAUTH, { path: "/oauth2/callback" });
    const saved = raw ? unsign(raw, config.MAILROOM_SECRET) : undefined;
    const { state, verifier } = saved ? (JSON.parse(saved) as { state: string; verifier: string }) : { state: "", verifier: "" };
    if (c.req.query("error")) return c.redirect(`/?flash=${encodeURIComponent(`Google said: ${c.req.query("error")}`)}`, 303);
    if (!state || c.req.query("state") !== state) return c.text("This sign-in was not started here, or it expired.\n", 400);
    const tokens = await exchangeCode(oauthClient, c.req.query("code") ?? "", verifier, endpoints);
    if (!grantedGmail(tokens)) {
      return c.redirect(`/?flash=${encodeURIComponent("Google did not grant read access to Gmail. Connect again and leave that box ticked.")}`, 303);
    }
    if (!tokens.refreshToken) {
      return c.redirect(`/?flash=${encodeURIComponent("Google sent no refresh token. Remove mailroom at myaccount.google.com/permissions and connect again.")}`, 303);
    }
    const gmail = gmailClient(async () => tokens.accessToken, endpoints.gmail);
    const profile = await gmail.profile();
    const email = profile.emailAddress.toLowerCase();
    await sql.query(
      `insert into mailroom_mailboxes (email, refresh_token, history_id, needs_reauth)
       values ($1, $2, $3, false)
       on conflict (email) do update set refresh_token = excluded.refresh_token, needs_reauth = false,
         history_id = coalesce(mailroom_mailboxes.history_id, excluded.history_id)`,
      [email, encrypt(tokens.refreshToken, config.MAILROOM_SECRET), profile.historyId],
    );
    await event(sql, null, "connected", { mailbox: email });
    if (config.GMAIL_MODE === "push") await queue.enqueue("watch", { mailbox: email }, { key: `watch:${email}` });
    return c.redirect(`/?flash=${encodeURIComponent(`Reading ${email} from now on.`)}`, 303);
  });

  app.get("/", async (c) => {
    const [mailboxes, pendingRows, recentRows, dead] = await Promise.all([
      sql.query<{ email: string; needs_reauth: boolean }>("select email, needs_reauth from mailroom_mailboxes order by connected_at limit 1"),
      sql.query<{ id: string; source: string; proposal_id: string; sender: string; subject: string; received_at: string | Date | null; link: string | null; body: string | null; triage: Triage | null }>(
        "select id, source, proposal_id, sender, subject, received_at, link, body, triage from mailroom_messages where status = 'proposed' order by received_at",
      ),
      sql.query<{ id: string; source: string; updated_at: string | Date; sender: string | null; subject: string | null; status: string; issue: Issue | null; triage: Triage | null; error: string | null; proposal_id: string | null; link: string | null }>(
        `select m.id, m.source, m.updated_at, m.sender, m.subject, m.status, m.issue, m.triage, m.error, m.proposal_id, m.link,
                (select e.detail->>'rule' from mailroom_events e where e.message_id = m.id and e.kind in ('skipped', 'ignored') order by e.id desc limit 1) as rule
         from mailroom_messages m where status in ('filed', 'skipped', 'ignored', 'rejected', 'failed', 'expired') order by updated_at desc limit 30`,
      ),
      queue.dead(100),
    ]);

    const pending: PendingView[] = [];
    for (const row of pendingRows.rows) {
      const proposal = await deps.guard.get(row.proposal_id);
      if (!proposal || proposal.status !== "pending") continue;
      const input = proposal.input as IssueInput;
      pending.push({
        proposalId: proposal.id,
        digest: proposal.digest,
        expiresAt: new Date(proposal.expiresAt),
        messageId: row.id,
        source: row.source,
        sender: row.sender,
        subject: row.subject,
        receivedAt: row.received_at ? new Date(row.received_at) : null,
        link: row.link,
        body: row.body ?? "",
        triage: row.triage,
        input,
      });
    }
    const recent: RecentView[] = recentRows.rows.map((row) => ({
      id: row.id,
      source: row.source,
      at: new Date(row.updated_at),
      sender: row.sender ?? "",
      subject: row.subject ?? "",
      status: row.status,
      issue: row.issue,
      reason:
        row.status === "failed"
          ? row.error
          : row.status === "skipped" || row.status === "ignored"
            ? ((row as { rule?: string | null }).rule ?? row.triage?.reason ?? null)
            : null,
      proposalId: row.proposal_id,
      link: row.link,
    }));
    const box = mailboxes.rows[0];
    return c.html(
      <Dashboard
        mailbox={box ? { email: box.email, needsReauth: box.needs_reauth, mode: config.GMAIL_MODE } : undefined}
        team={deps.team.key}
        slack={options.slack}
        pending={pending}
        recent={recent}
        dead={dead.length}
        flash={c.req.query("flash")}
      />,
    );
  });

  /** After a decision: back to the page, saying what happened. */
  const answer = (outcome: GuardResult) => {
    switch (outcome.status) {
      case "executed": {
        const issue = outcome.output as Issue;
        return `Created ${issue.identifier}.`;
      }
      case "failed":
        return `Linear did not take it: ${outcome.error} It can be tried again from the list.`;
      case "denied":
        return outcome.reason === "rejected_by_user" ? "Marked as not a task." : outcome.message;
      default:
        return "Done.";
    }
  };
  const back = (outcome: GuardResult) => `/?flash=${encodeURIComponent(answer(outcome))}`;

  app.post("/proposals/:id/approve", async (c) => {
    const form = await c.req.parseBody();
    return c.redirect(back(await approve(deps, c.req.param("id"), String(form.digest ?? ""))), 303);
  });

  app.post("/proposals/:id/reject", async (c) => c.redirect(back(await reject(deps, c.req.param("id"))), 303));

  app.post("/proposals/:id/retry", async (c) => c.redirect(back(await retry(deps, c.req.param("id"))), 303));

  app.post("/proposals/:id/edit", async (c) => {
    const form = await c.req.parseBody();
    const due = String(form.dueDate ?? "").trim();
    const outcome = await editAndApprove(deps, c.req.param("id"), {
      title: String(form.title ?? ""),
      description: String(form.description ?? "").replace(/\r\n/g, "\n"),
      priority: Number(form.priority ?? 0),
      dueDate: due === "" ? null : due,
    });
    return c.redirect(back(outcome), 303);
  });

  app.onError((error, c) => {
    process.stderr.write(`[mailroom] ${c.req.method} ${c.req.path}: ${error.message}\n`);
    return c.text("Something went wrong on mailroom's side. The log has the details.\n", 500);
  });

  return app;
}
