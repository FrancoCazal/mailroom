import type { Child, FC } from "hono/jsx";
import type { Issue } from "../linear/api.js";
import type { SlackState } from "../runtime.js";
import type { Triage } from "../triage/triage.js";

/**
 * The page a person approves on. Server-rendered HTML with plain forms: it
 * works without JavaScript, and every action is a POST the server checks.
 *
 * The look is a sorting office: each proposal is an envelope with an airmail
 * border, a stamp for where it came from and a postmark for how sure the
 * model is; what was decided is stamped below.
 */

const CSS = `
:root{
  --paper:#f1ede4; --card:#fffdf8; --slip:#faf7f0; --ink:#1c2541; --ink-2:#3c4459; --muted:#525b70; --line:#ddd6c7; --line-2:#d6cfbf;
  --red:#b33a2a; --red-mark:#c8402f; --red-soft:rgba(200,64,47,.1); --blue:#2b4ea2; --blue-soft:rgba(43,78,162,.1); --grey:#646c80;
  --warn:#8a5a00; --warn-soft:#f8ecd2; --on-ink:#fffdf8; --press:#0e1428; --chip:#ebe5d8;
  --sans:Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  --display:"Bricolage Grotesque",Geist,ui-sans-serif,system-ui,sans-serif;
  --mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --airmail:repeating-linear-gradient(135deg,var(--red-mark) 0 12px,var(--card) 12px 18px,var(--blue) 18px 30px,var(--card) 30px 36px);
  color-scheme:light;
}
@media (prefers-color-scheme:dark){:root{
  --paper:#10141f; --card:#171c2b; --slip:#141927; --ink:#e8ebf2; --ink-2:#c9cedb; --muted:#a3aabb; --line:#2a3145; --line-2:#343c52;
  --red:#f08a7b; --red-mark:#e0614f; --red-soft:rgba(224,97,79,.16); --blue:#8fa9f2; --blue-soft:rgba(143,169,242,.15); --grey:#9aa1b3;
  --warn:#e8b860; --warn-soft:#2c2617; --on-ink:#10141f; --press:#6f7da3; --chip:#232a3d; color-scheme:dark;}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 var(--sans)}
body::before{content:"";display:block;height:8px;background:repeating-linear-gradient(135deg,var(--red-mark) 0 14px,transparent 14px 22px,var(--blue) 22px 36px,transparent 36px 44px)}
a{color:var(--blue)} a:hover{color:var(--ink)}
main{max-width:1120px;margin:0 auto;padding:24px 20px 72px}
.mono,.meta{font-family:var(--mono)}
.meta{font-size:12.5px;color:var(--muted);overflow-wrap:anywhere}
header.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px}
.brand{display:flex;align-items:center;gap:10px;font-family:var(--mono);font-size:19px;font-weight:600;letter-spacing:-.02em;color:var(--ink);text-decoration:none}
.brand .word span{color:var(--red-mark)}
.route{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-family:var(--mono);font-size:12.5px;color:var(--muted)}
.route .stop{display:flex;align-items:center;gap:6px}
.route .stop::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--blue)}
.route .stop.off::before{background:var(--grey)}
.route .stop.down::before{background:var(--red-mark)}
.route .dash{width:18px;border-top:1.5px dashed var(--line-2)}
.route .dest{padding:4px 10px;border-radius:6px;background:var(--ink);color:var(--on-ink)}
.hero{display:flex;flex-direction:column;gap:4px;margin:28px 0 24px;padding-bottom:14px;border-bottom:2px solid var(--ink)}
.kicker{font-family:var(--mono);font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--red)}
h1{margin:0;font-family:var(--display);font-size:clamp(34px,6vw,56px);line-height:1;font-weight:800;letter-spacing:-.04em}
.hero p{margin:8px 0 0;color:var(--muted);max-width:580px}
h2.section{display:flex;align-items:baseline;gap:10px;margin:44px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--ink);font-family:var(--display);font-size:24px;font-weight:800;letter-spacing:-.02em}
h2.section small{font-family:var(--mono);font-size:12px;font-weight:400;letter-spacing:0;color:var(--muted)}
.notice{margin:0 0 14px;padding:12px 14px;border:1.5px solid var(--warn);border-radius:8px;background:var(--warn-soft)}
.notice.bad{border-color:var(--red);background:var(--red-soft)}
.empty{margin:0;padding:26px 20px;border:1.5px dashed var(--line-2);border-radius:12px;text-align:center;color:var(--muted)}
.proposal{padding:5px;border-radius:14px;background:var(--airmail);margin-bottom:20px;box-shadow:0 18px 30px -22px rgba(28,37,65,.55)}
.proposal>.inner{display:flex;flex-wrap:wrap;border-radius:10px;background:var(--card);overflow:hidden}
.envelope{position:relative;flex:1 1 320px;min-width:0;padding:22px 24px;display:flex;flex-direction:column;gap:12px}
.issue{flex:1.3 1 380px;min-width:0;padding:22px 24px;display:flex;flex-direction:column;gap:12px;background:var(--slip);border-left:1.5px dashed var(--line-2)}
@media (max-width:760px){.issue{border-left:0;border-top:1.5px dashed var(--line-2)}}
.stamp{position:absolute;top:18px;right:18px;width:62px;height:74px;padding:5px;background:radial-gradient(circle,transparent 2.4px,#fff 2.8px) -4px -4px/8px 8px;filter:drop-shadow(0 0 .6px rgba(28,37,65,.7))}
.stamp div{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;background:var(--blue);color:#fffdf8;font-family:var(--mono);font-size:8.5px;font-weight:600;letter-spacing:.14em}
.stamp.slack div{background:var(--red-mark)}
.postmark{position:absolute;top:14px;right:46px;transform:rotate(-8deg);opacity:.88;color:var(--ink)}
.from{display:flex;align-items:center;gap:10px;padding-right:150px}
.avatar{flex:none;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;background:var(--chip);font-weight:600;font-size:13px}
.who{min-width:0;display:flex;flex-direction:column}
.who b{font-weight:600}
.subject{margin-top:6px;font-family:var(--display);font-weight:600;font-size:19px;letter-spacing:-.01em}
blockquote{margin:0;padding:4px 0 4px 14px;border-left:2px solid var(--line);color:var(--ink-2);font-size:14px;white-space:pre-wrap;max-height:220px;overflow:auto}
.foot{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:auto;padding-top:6px}
.label{font-family:var(--mono);font-size:11.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
.issue .title{margin:0;font-family:var(--display);font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.015em;text-wrap:pretty}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{font-family:var(--mono);font-size:12px;border:1px solid var(--line-2);border-radius:6px;padding:2px 9px}
.chip.prio{display:flex;align-items:center;gap:6px;border:0;font-weight:600;background:var(--chip);color:var(--grey)}
.chip.prio::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.chip.p1,.chip.p2{background:var(--red-soft);color:var(--red)} .chip.p3{background:var(--blue-soft);color:var(--blue)}
.why{margin:0;font-size:14px;color:var(--muted)} .why b{color:var(--ink);font-weight:600}
.desc{font-size:13.5px;white-space:pre-wrap;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;max-height:180px;overflow:auto;color:var(--ink-2)}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.actions .meta{margin-left:auto}
form{margin:0}
button,.button{font:inherit;border-radius:10px;border:1.5px solid var(--ink);background:transparent;color:var(--ink);padding:0 16px;min-height:44px;cursor:pointer;display:inline-flex;align-items:center}
button:hover,.button:hover{background:var(--chip)}
button.primary{border-color:var(--ink);background:var(--ink);color:var(--on-ink);font-weight:600;box-shadow:0 3px 0 var(--press);transition:transform .12s,box-shadow .12s}
button.primary:hover{transform:translateY(-1px);box-shadow:0 4px 0 var(--press);background:var(--ink)}
button.quiet{border-color:transparent;color:var(--muted);text-decoration:underline;text-underline-offset:3px}
button:focus-visible,summary:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,a:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
details.edit summary{list-style:none;width:max-content}
details.edit summary::-webkit-details-marker{display:none}
details.edit[open] summary{background:var(--chip)}
details.edit form{display:grid;gap:10px;margin-top:12px;padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
label{display:grid;gap:4px;font-size:13px;color:var(--muted)}
input,textarea,select{font:inherit;color:var(--ink);background:var(--card);border:1.5px solid var(--line-2);border-radius:8px;padding:8px 10px}
textarea{min-height:140px;font-size:13.5px}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.recent{list-style:none;margin:0;padding:0}
.recent li{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;padding:14px 4px;border-bottom:1px solid var(--line)}
.recent .when{width:128px;font-family:var(--mono);font-size:12px;color:var(--muted)}
.recent .what{flex:1 1 260px;min-width:0;display:flex;flex-direction:column}
.recent .end{display:flex;flex-direction:column;align-items:flex-end;gap:8px}
.outcome{font-family:var(--mono);font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;padding:3px 10px;border-radius:4px;border:2px solid var(--grey);color:var(--grey);transform:rotate(-2deg);text-decoration:none}
.recent li:nth-child(even) .outcome{transform:rotate(1.5deg)}
.outcome.filed{border-color:var(--blue);color:var(--blue)} .outcome.failed{border-color:var(--red);color:var(--red)}
@media (max-width:640px){.recent .when{display:none}.from{padding-right:96px}.postmark{right:12px;top:96px}}
.login{max-width:400px;margin:12vh auto 0;padding:5px;border-radius:14px;background:var(--airmail)}
.login form{display:grid;gap:14px;padding:26px;border-radius:10px;background:var(--card)}
.login p.lead{margin:0;color:var(--muted);font-size:14px}
`;

const Mark: FC<{ size?: number }> = ({ size = 32 }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
    <rect x="3" y="8.5" width="21" height="15.5" rx="3" fill="var(--card)" stroke="currentColor" stroke-width="2" />
    <path d="M4.5 11l9 6.5 9-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
    <circle cx="24.5" cy="9" r="6" fill="var(--red-mark)" />
    <path d="M21.8 9.2l1.8 1.8 3.4-3.6" fill="none" stroke="var(--card)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

const Brand: FC = () => (
  <a class="brand" href="/">
    <Mark />
    <span class="word">
      mail<span>room</span>
    </span>
  </a>
);

export const Page: FC<{ title: string; children: Child }> = ({ title, children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      {/* Not no-referrer: under it, browsers send "Origin: null" with the page's
          own forms, and the server's origin check would refuse every one. */}
      <meta name="referrer" content="same-origin" />
      <meta name="theme-color" content="#f1ede4" />
      <title>{title}</title>
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      {/* The faces load from Google Fonts; without them the system's own sans
          and mono take over and nothing else changes. */}
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,800&family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500;600&display=swap"
      />
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </head>
    <body>
      <main>{children}</main>
    </body>
  </html>
);

/** The tab's icon: the envelope and the red seal, drawn heavier to read at 16 px. */
export const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1c2541"/><rect x="3" y="10" width="20" height="14" rx="2.5" fill="none" stroke="#fffdf8" stroke-width="3.2"/><path d="M4.5 12.5l8.5 6 8.5-6" fill="none" stroke="#fffdf8" stroke-width="2.6" stroke-linejoin="round"/><circle cx="24.5" cy="9.5" r="6" fill="#e0614f"/></svg>`;

export const Login: FC<{ error?: string | undefined }> = ({ error }) => (
  <Page title="mailroom · sign in">
    <div class="login">
      <form method="post" action="/login">
        <Brand />
        <p class="lead">The sorting table is yours alone. Sign in with the token in MAILROOM_UI_TOKEN.</p>
        {error ? <p class="notice bad">{error}</p> : null}
        <label>
          Access token
          <input type="password" name="token" autocomplete="current-password" required />
        </label>
        <button class="primary" type="submit">
          Sign in
        </button>
      </form>
    </div>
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

/** "Ana Pérez <ana@x.py>" as a name and an address; anything else as it is. */
function split(sender: string): { name: string; address: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(sender);
  if (match?.[1]) return { name: match[1], address: match[2] ?? "" };
  return { name: sender, address: "" };
}

function initials(name: string): string {
  const letters = name
    .replace(/[^\p{L}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase());
  return (letters.length > 1 ? `${letters[0]}${letters.at(-1)}` : (letters[0] ?? "?")).slice(0, 2);
}

/** The model's confidence, drawn as a postmark cancelling the stamp. */
const Postmark: FC<{ confidence: number }> = ({ confidence }) => {
  const percent = `${Math.round(confidence * 100)}%`;
  return (
    <svg class="postmark" viewBox="0 0 150 76" width="150" height="76" role="img" aria-label={`Confidence ${percent}`}>
      <path
        d="M0 22q9-6 18 0t18 0t18 0M0 34q9-6 18 0t18 0t18 0M0 46q9-6 18 0t18 0t18 0M0 58q9-6 18 0t18 0t18 0"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
      />
      <circle cx="96" cy="38" r="32" fill="none" stroke="currentColor" stroke-width="2" />
      <circle cx="96" cy="38" r="25" fill="none" stroke="currentColor" stroke-width="1" />
      <text x="96" y="41" text-anchor="middle" font-family="Geist Mono, monospace" font-size="15" font-weight="600" fill="currentColor">
        {percent}
      </text>
      <text x="96" y="54" text-anchor="middle" font-family="Geist Mono, monospace" font-size="6.5" letter-spacing="1.4" fill="currentColor">
        SURE
      </text>
    </svg>
  );
};

const Proposal: FC<{ item: PendingView; team: string }> = ({ item, team }) => {
  const p = item.input.priority;
  const from = split(item.sender);
  const slack = item.source === "slack";
  return (
    <article class="proposal" aria-label={`Proposal for: ${item.subject}`}>
      <div class="inner">
        <section class="envelope">
          <div class={`stamp${slack ? " slack" : ""}`} aria-hidden="true">
            <div>
              <svg viewBox="0 0 32 32" width="22" height="22">
                <rect x="4" y="9" width="20" height="15" rx="3" fill="none" stroke="currentColor" stroke-width="2.4" />
                <path d="M5.5 11.5l8.5 6 8.5-6" fill="none" stroke="currentColor" stroke-width="2.4" />
              </svg>
              {slack ? "SLACK" : "GMAIL"}
            </div>
          </div>
          {item.triage ? <Postmark confidence={item.triage.confidence} /> : null}
          <div class="from">
            <span class="avatar" aria-hidden="true">
              {initials(from.name)}
            </span>
            <div class="who">
              <b>{from.name}</b>
              {/* The whole sender, as the message gave it: the address is what tells
                  a real colleague from someone borrowing their name. */}
              {from.address ? <span class="meta">{item.sender}</span> : null}
            </div>
          </div>
          <div class="subject">{item.subject || "(no subject)"}</div>
          <blockquote>{item.body.slice(0, 1200)}</blockquote>
          <div class="foot meta">
            <span>{when(item.receivedAt)} UTC</span>
            {item.link ? (
              <a href={item.link} target="_blank" rel="noopener noreferrer">
                {slack ? "Open in Slack ↗" : "Open in Gmail ↗"}
              </a>
            ) : null}
          </div>
        </section>
        <section class="issue">
          <span class="label">Proposed issue → {team}</span>
          <h3 class="title">{item.input.title}</h3>
          <div class="chips">
            <span class={`chip prio p${p}`}>{PRIORITY[p] ?? `priority ${p}`}</span>
            {item.input.dueDate ? <span class="chip">due {item.input.dueDate}</span> : null}
            {item.triage ? <span class="chip">{item.triage.category}</span> : null}
          </div>
          {item.triage ? (
            <p class="why">
              <b>Why · </b>
              {item.triage.reason}
            </p>
          ) : null}
          <span class="label">Description, in Markdown, as Linear gets it</span>
          <div class="desc">{item.input.description}</div>
          <div class="actions">
            <form method="post" action={`/proposals/${item.proposalId}/approve`}>
              <input type="hidden" name="digest" value={item.digest} />
              <button class="primary" type="submit">
                Create the issue
              </button>
            </form>
            <form method="post" action={`/proposals/${item.proposalId}/reject`}>
              <button class="quiet" type="submit">
                Not a task
              </button>
            </form>
            <span class="meta">waits until {when(item.expiresAt)} UTC</span>
          </div>
          <details class="edit">
            <summary class="button">Change it before creating</summary>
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
      </div>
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
      <Brand />
      <div class="route">
        {mailbox ? (
          <span class={`stop${mailbox.needsReauth ? " down" : ""}`}>
            Gmail · {mailbox.email} · {mailbox.mode === "push" ? "push" : "polling"}
          </span>
        ) : (
          <span class="stop off">no mailbox connected</span>
        )}
        {slack ? (
          <>
            <span class="dash" aria-hidden="true" />
            <span class={`stop${slack.connected ? "" : slack.stopped ? " down" : " off"}`}>
              Slack {slack.team}
              {slack.connected ? "" : slack.stopped ? " stopped" : " connecting"}
            </span>
          </>
        ) : null}
        <span class="dash" aria-hidden="true" />
        <span class="dest">issues go to {team}</span>
      </div>
    </header>

    <section class="hero">
      <span class="kicker">Sorting table</span>
      <h1>{pending.length === 0 ? "Nothing waiting" : `${pending.length} waiting for you`}</h1>
      <p>
        Each envelope holds a request the model found{slack ? " in your mail or Slack" : " in your mail"}. Nothing reaches
        Linear until you approve it, exactly as you see it here.
      </p>
    </section>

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

    {pending.length === 0 ? (
      <p class="empty">Nothing to decide. New requests appear here as they arrive, from email{slack ? " and Slack" : ""}.</p>
    ) : (
      pending.map((item) => <Proposal item={item} team={team} />)
    )}

    <h2 class="section">
      Recently sorted <small>last {recent.length}</small>
    </h2>
    {recent.length === 0 ? (
      <p class="empty">Nothing handled yet.</p>
    ) : (
      <ol class="recent">
        {recent.map((row) => (
          <li>
            <span class="when">{when(row.at)}</span>
            <div class="what">
              <span>{row.subject || "(no subject)"}</span>
              <span class="meta">
                {row.sender}
                {row.reason ? ` · ${row.reason}` : ""}
              </span>
            </div>
            <div class="end">
              {row.issue ? (
                <a class="outcome filed" href={row.issue.url} target="_blank" rel="noopener noreferrer">
                  {row.issue.identifier} ↗
                </a>
              ) : (
                <span class={`outcome ${row.status}`}>{OUTCOME[row.status] ?? row.status}</span>
              )}
              {row.status === "failed" && row.proposalId ? (
                <form method="post" action={`/proposals/${row.proposalId}/retry`}>
                  <button type="submit">Try again</button>
                </form>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    )}
  </Page>
);
