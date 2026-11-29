import type { Child, FC } from "hono/jsx";
import type { Issue } from "../linear/api.js";
import type { SlackState } from "../runtime.js";
import type { Triage } from "../triage/triage.js";

/**
 * The page a person approves on. Server-rendered HTML with plain forms: it
 * works without JavaScript, and every action is a POST the server checks.
 */

const CSS = `
:root{
  --paper:#f4f5f2; --card:#ffffff; --ink:#1d2321; --muted:#5d6762; --line:#d9ddd8;
  --stamp:#2f5d50; --stamp-soft:#e3ece8; --warn:#9a5b00; --warn-soft:#fbf0dd; --bad:#a3302a; --bad-soft:#f8e5e3;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  color-scheme:light;
}
@media (prefers-color-scheme:dark){:root{
  --paper:#151917; --card:#1d2220; --ink:#e7ebe8; --muted:#9aa49f; --line:#323a36;
  --stamp:#8cc6b2; --stamp-soft:#20302a; --warn:#e2b25c; --warn-soft:#2d2617; --bad:#ec8f88; --bad-soft:#331f1d; color-scheme:dark;}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--stamp)}
main{max-width:1080px;margin:0 auto;padding:24px 16px 64px}
header.top{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:28px}
.brand{font-family:var(--mono);font-size:18px;font-weight:700;letter-spacing:-.01em}
.brand span{color:var(--stamp)}
.status{font-family:var(--mono);font-size:12.5px;color:var(--muted)}
h2{font-size:15px;font-weight:600;margin:32px 0 12px;display:flex;gap:8px;align-items:baseline}
h2 small{font-family:var(--mono);font-weight:400;color:var(--muted)}
.notice{border:1px solid var(--line);border-left:3px solid var(--warn);background:var(--warn-soft);padding:12px 14px;border-radius:6px;margin:0 0 16px}
.notice.bad{border-left-color:var(--bad);background:var(--bad-soft)}
.empty{color:var(--muted);padding:20px;border:1px dashed var(--line);border-radius:8px;text-align:center}
.proposal{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);border:1px solid var(--line);background:var(--card);border-radius:10px;margin-bottom:16px;overflow:hidden}
@media (max-width:760px){.proposal{grid-template-columns:1fr}}
.envelope{padding:16px 18px;border-right:1px solid var(--line)}
@media (max-width:760px){.envelope{border-right:0;border-bottom:1px solid var(--line)}}
.meta{font-family:var(--mono);font-size:12.5px;color:var(--muted);word-break:break-word}
.subject{font-weight:600;margin:4px 0 10px}
blockquote{margin:0;padding:10px 12px;border-left:3px solid var(--line);color:var(--muted);font-size:13.5px;white-space:pre-wrap;max-height:220px;overflow:auto}
.issue{padding:16px 18px;display:flex;flex-direction:column;gap:10px}
.issue .title{font-size:16px;font-weight:600}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{font-family:var(--mono);font-size:12px;border:1px solid var(--line);border-radius:4px;padding:1px 7px;color:var(--muted)}
.chip.p1{border-color:var(--bad);color:var(--bad)} .chip.p2{border-color:var(--warn);color:var(--warn)}
.why{font-size:13.5px;color:var(--muted)}
.desc{font-size:13.5px;white-space:pre-wrap;background:var(--paper);border-radius:6px;padding:10px 12px;max-height:180px;overflow:auto}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:4px}
form{margin:0}
button{font:inherit;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:8px 14px;min-height:40px;cursor:pointer}
button.primary{background:var(--stamp);border-color:var(--stamp);color:var(--card);font-weight:600}
button:focus-visible,summary:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--stamp);outline-offset:2px}
details.edit summary{cursor:pointer;color:var(--stamp);font-size:14px;padding:8px 0}
details.edit form{display:grid;gap:10px;margin-top:6px}
label{display:grid;gap:4px;font-size:13px;color:var(--muted)}
input,textarea,select{font:inherit;color:var(--ink);background:var(--card);border:1px solid var(--line);border-radius:6px;padding:8px 10px}
textarea{min-height:140px;font-size:13.5px}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top;font-size:14px}
th{font-size:12px;font-weight:600;color:var(--muted)}
tr:last-child td{border-bottom:0}
td.when{font-family:var(--mono);font-size:12.5px;color:var(--muted);white-space:nowrap}
.outcome{font-family:var(--mono);font-size:12.5px}
.outcome.filed{color:var(--stamp)} .outcome.failed{color:var(--bad)} .outcome.skipped,.outcome.ignored,.outcome.rejected,.outcome.expired{color:var(--muted)}
@media (max-width:640px){td.when,th.when{display:none}}
.login{max-width:360px;margin:12vh auto;display:grid;gap:12px}
`;

export const Page: FC<{ title: string; children: Child }> = ({ title, children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      {/* Not no-referrer: under it, browsers send "Origin: null" with the page's
          own forms, and the server's origin check would refuse every one. */}
      <meta name="referrer" content="same-origin" />
      <title>{title}</title>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </head>
    <body>
      <main>{children}</main>
    </body>
  </html>
);

export const Login: FC<{ error?: string | undefined }> = ({ error }) => (
  <Page title="mailroom · sign in">
    <form class="login" method="post" action="/login">
      <div class="brand">
        mail<span>room</span>
      </div>
      {error ? <p class="notice bad">{error}</p> : null}
      <label>
        Access token
        <input type="password" name="token" autocomplete="current-password" required />
      </label>
      <button class="primary" type="submit">
        Sign in
      </button>
    </form>
  </Page>
);

const PRIORITY = ["no priority", "urgent", "high", "medium", "low"];

export interface PendingView {
  proposalId: string;
  digest: string;
  expiresAt: Date;
  messageId: string;
  /** gmail or slack. */
  source: string;
  sender: string;
  subject: string;
  receivedAt: Date | null;
  link: string | null;
  body: string;
  triage: Triage | null;
  input: { title: string; description: string; priority: number; dueDate: string | null };
}

export interface RecentView {
  id: string;
  source: string;
  at: Date;
  sender: string;
  subject: string;
  status: string;
  issue: Issue | null;
  reason: string | null;
  proposalId: string | null;
  link: string | null;
}

export interface MailboxView {
  email: string;
  needsReauth: boolean;
  mode: "poll" | "push";
}

const when = (date: Date | null) => (date ? date.toISOString().slice(0, 16).replace("T", " ") : "");

const Proposal: FC<{ item: PendingView; team: string }> = ({ item, team }) => {
  const p = item.input.priority;
  return (
    <article class="proposal" aria-label={`Proposal for: ${item.subject}`}>
      <section class="envelope">
        <div class="meta">{item.sender}</div>
        <div class="meta">{when(item.receivedAt)} UTC</div>
        <div class="subject">{item.subject}</div>
        <blockquote>{item.body.slice(0, 1200)}</blockquote>
        {item.link ? (
          <p class="meta">
            <a href={item.link} target="_blank" rel="noopener noreferrer">
              {item.source === "slack" ? "Open in Slack ↗" : "Open in Gmail ↗"}
            </a>
          </p>
        ) : null}
      </section>
      <section class="issue">
        <div class="meta">Proposed issue in {team}</div>
        <div class="title">{item.input.title}</div>
        <div class="chips">
          <span class={`chip p${p}`}>{PRIORITY[p] ?? `priority ${p}`}</span>
          {item.input.dueDate ? <span class="chip">due {item.input.dueDate}</span> : null}
          {item.triage ? <span class="chip">{item.triage.category}</span> : null}
          {item.triage ? <span class="chip">confidence {Math.round(item.triage.confidence * 100)}%</span> : null}
        </div>
        {item.triage ? <p class="why">Why: {item.triage.reason}</p> : null}
        <div class="meta">Description, in Markdown, as Linear gets it</div>
        <div class="desc">{item.input.description}</div>
        <div class="actions">
          <form method="post" action={`/proposals/${item.proposalId}/approve`}>
            <input type="hidden" name="digest" value={item.digest} />
            <button class="primary" type="submit">
              Create the issue
            </button>
          </form>
          <form method="post" action={`/proposals/${item.proposalId}/reject`}>
            <button type="submit">Not a task</button>
          </form>
          <span class="meta">waits until {when(item.expiresAt)} UTC</span>
        </div>
        <details class="edit">
          <summary>Change it before creating</summary>
          <form method="post" action={`/proposals/${item.proposalId}/edit`}>
            <label>
              Title
              <input name="title" value={item.input.title} maxlength={255} required />
            </label>
            <div class="row2">
              <label>
                Priority
                <select name="priority">
                  {[1, 2, 3, 4, 0].map((value) => (
                    <option value={String(value)} selected={value === p}>
                      {PRIORITY[value]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Due date
                <input type="date" name="dueDate" value={item.input.dueDate ?? ""} />
              </label>
            </div>
            <label>
              Description
              <textarea name="description">{item.input.description}</textarea>
            </label>
            <div class="actions">
              <button class="primary" type="submit">
                Create it as edited
              </button>
            </div>
          </form>
        </details>
      </section>
    </article>
  );
};

const OUTCOME: Record<string, string> = {
  filed: "filed",
  // A rule stopped it before the model: own mail, a copy, a newsletter.
  skipped: "skipped",
  // The model read it and found nothing to do.
  ignored: "not a task",
  rejected: "you said no",
  failed: "failed",
  expired: "expired",
};

export const Dashboard: FC<{
  mailbox: MailboxView | undefined;
  team: string;
  slack?: SlackState | undefined;
  pending: PendingView[];
  recent: RecentView[];
  dead: number;
  flash?: string | undefined;
}> = ({ mailbox, team, slack, pending, recent, dead, flash }) => (
  <Page title={pending.length ? `(${pending.length}) mailroom` : "mailroom"}>
    <header class="top">
      <div class="brand">
        mail<span>room</span>
      </div>
      <div class="status">
        {mailbox ? (
          <>
            reading {mailbox.email} · {mailbox.mode === "push" ? "push" : "polling"}
          </>
        ) : (
          <>no mailbox connected</>
        )}
        {slack ? <> · Slack {slack.team}{slack.connected ? "" : slack.stopped ? " stopped" : " connecting"}</> : null}
        {" "}· issues go to {team}
      </div>
    </header>

    {flash ? (
      <p class="notice" role="status">
        {flash}
      </p>
    ) : null}
    {!mailbox ? (
      <p class="notice">
        Connect the Gmail account to read. mailroom asks for read-only access: it never sends, labels or deletes mail.{" "}
        <a href="/connect">Connect Gmail</a>
      </p>
    ) : mailbox.needsReauth ? (
      <p class="notice bad">
        Google stopped accepting mailroom's access to {mailbox.email}, so nothing new is being read. Apps in testing lose it
        after 7 days. <a href="/connect">Connect again</a>
      </p>
    ) : null}
    {slack?.stopped ? (
      <p class="notice bad">
        Slack stopped accepting mailroom's connection ({slack.stopped}), so messages in {slack.team} are not being read. Check
        SLACK_APP_TOKEN and that Socket Mode is on in the app's settings, then restart mailroom.
      </p>
    ) : null}
    {dead > 0 ? (
      <p class="notice bad">
        {dead} step{dead === 1 ? "" : "s"} failed for good after every retry. The messages are marked failed below.
      </p>
    ) : null}

    <h2>
      Waiting for you <small>{pending.length}</small>
    </h2>
    {pending.length === 0 ? (
      <p class="empty">Nothing to decide. New requests appear here as they arrive, from email{slack ? " and Slack" : ""}.</p>
    ) : (
      pending.map((item) => <Proposal item={item} team={team} />)
    )}

    <h2>
      Recently <small>last {recent.length}</small>
    </h2>
    {recent.length === 0 ? (
      <p class="empty">Nothing handled yet.</p>
    ) : (
      <table>
        <thead>
          <tr>
            <th class="when">When</th>
            <th>Message</th>
            <th>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {recent.map((row) => (
            <tr>
              <td class="when">{when(row.at)}</td>
              <td>
                <div>{row.subject || "(no subject)"}</div>
                <div class="meta">{row.sender}</div>
              </td>
              <td>
                <div class={`outcome ${row.status}`}>
                  {row.issue ? (
                    <a href={row.issue.url} target="_blank" rel="noopener noreferrer">
                      {row.issue.identifier} ↗
                    </a>
                  ) : (
                    (OUTCOME[row.status] ?? row.status)
                  )}
                </div>
                {row.reason ? <div class="meta">{row.reason}</div> : null}
                {row.status === "failed" && row.proposalId ? (
                  <form method="post" action={`/proposals/${row.proposalId}/retry`}>
                    <button type="submit">Try again</button>
                  </form>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
  </Page>
);
