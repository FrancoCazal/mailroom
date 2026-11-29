import type { LanguageModel } from "ai";
import { createGuard, type Guard, type GuardResult, type Proposal, writeTool } from "writegate";
import { PostgresStore } from "writegate/postgres";
import { z } from "zod";
import { event, type Sql } from "./db.js";
import type { Gmail } from "./gmail/api.js";
import { HistoryGone } from "./gmail/api.js";
import { addressOf, parseMessage } from "./gmail/parse.js";
import { type Issue, type Linear, uuidFromKey } from "./linear/api.js";
import type { Handler, Job, Queue } from "./queue.js";
import { type Triage, triage } from "./triage/triage.js";

/**
 * The pipeline, one job per step, each safe to run twice:
 *
 *   sync     read the mailbox's history since the last ID; a new message is a row, once
 *   fetch    read the message; bulk and automatic mail stops here, by rule
 *   triage   the model reads it; a request becomes a proposal, waiting for a person
 *
 * Then the person decides on the page: approve, edit and approve, or reject.
 * Approving creates the Linear issue, once, through writegate.
 */

export const TOOL = "linear_create_issue";

export interface Team {
  id: string;
  key: string;
  name: string;
}

export interface Deps {
  sql: Sql;
  queue: Queue;
  guard: Guard;
  linear: Linear;
  team: Team;
  model: LanguageModel;
  /** The endpoint takes a JSON Schema in the request. */
  structuredOutputs?: boolean;
  owner: string;
  maxEmailChars: number;
  /** A Gmail client for a connected mailbox, its token refreshed as needed. */
  gmailFor(mailbox: string): Promise<Gmail>;
  /** The Slack workspace's name, when Slack is a source. */
  slackTeam?: string;
  clock?: () => Date;
}

export const issueInput = z.object({
  messageId: z.string().min(1),
  teamId: z.string().min(1),
  title: z.string().trim().min(1, "The title is empty.").max(255),
  description: z.string().max(20_000),
  priority: z.number().int().min(0).max(4),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
});

export type IssueInput = z.output<typeof issueInput>;

export function createIssueGuard(options: { sql: Sql; linear: Linear; team: Team; approvalDays: number; clock?: () => Date }): Guard {
  const { linear, team } = options;
  return createGuard({
    store: new PostgresStore(options.sql),
    approvalTtlMs: options.approvalDays * 86_400_000,
    ...(options.clock ? { clock: options.clock } : {}),
    tools: {
      [TOOL]: writeTool({
        description: "Create a Linear issue for an email",
        input: issueInput,
        validate: (input) =>
          input.teamId === team.id ? [] : [{ code: "team", message: `Issues go to ${team.key} only.`, path: "teamId" }],
        summarize: (input) => `Create “${input.title}” in ${team.key}`,
        // The same email proposes once at a time: a second triage of it finds
        // the first proposal instead of making another.
        dedupe: "run",
        execute: async (input, ctx): Promise<Issue> =>
          linear.createIssue(uuidFromKey(ctx.idempotencyKey), {
            teamId: input.teamId,
            title: input.title,
            description: input.description,
            priority: input.priority,
            dueDate: input.dueDate,
          }),
      }),
    },
  });
}

export interface MessageRow {
  id: string;
  /** gmail or slack. */
  source: string;
  mailbox: string;
  external_id: string;
  sender: string | null;
  subject: string | null;
  received_at: Date | string | null;
  link: string | null;
  body: string | null;
  status: string;
  triage: Triage | null;
  proposal_id: string | null;
  issue: Issue | null;
  error: string | null;
}

export async function message(sql: Pick<Sql, "query">, id: string): Promise<MessageRow | undefined> {
  const { rows } = await sql.query<MessageRow>("select * from mailroom_messages where id = $1", [id]);
  return rows[0];
}

async function setStatus(sql: Pick<Sql, "query">, id: string, status: string, patch: Record<string, unknown> = {}): Promise<void> {
  const keys = Object.keys(patch);
  const sets = keys.map((key, i) => `${key} = $${i + 3}`);
  await sql.query(
    `update mailroom_messages set status = $2, updated_at = now()${sets.length ? `, ${sets.join(", ")}` : ""} where id = $1`,
    [id, status, ...keys.map((key) => {
      const value = patch[key];
      return value !== null && typeof value === "object" && !(value instanceof Date) ? JSON.stringify(value) : value;
    })],
  );
}

/** Mail in these places asks nothing of anyone, and why, as the page says it. */
const SKIP_LABELS: Record<string, string> = {
  SENT: "sent from this account",
  DRAFT: "a draft",
  SPAM: "in spam",
  TRASH: "in the trash",
  CHAT: "a chat message",
};

/** Gives a message its Message-ID; false when another copy already has it. */
async function claimMessageId(sql: Pick<Sql, "query">, id: string, messageId: string): Promise<boolean> {
  try {
    await sql.query("update mailroom_messages set rfc_message_id = $2 where id = $1", [id, messageId]);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return false;
    throw error;
  }
}

/** The issue's description: the model's summary, then where it came from. */
export function describeIssue(
  row: Pick<MessageRow, "sender" | "subject" | "received_at" | "link"> & { source?: string },
  summary: string,
): string {
  const received = row.received_at ? new Date(row.received_at).toISOString().slice(0, 16).replace("T", " ") : "";
  const slack = row.source === "slack";
  return [
    summary.trim(),
    "",
    "---",
    `**From:** ${row.sender ?? ""}  `,
    slack ? `**Channel:** ${row.subject ?? ""}  ` : `**Subject:** ${row.subject ?? ""}  `,
    `**${slack ? "Posted" : "Received"}:** ${received} UTC  `,
    row.link ? (slack ? `[Open the message in Slack](${row.link})` : `[Open the email in Gmail](${row.link})`) : "",
    "",
    "_Filed by mailroom after a person approved it._",
  ]
    .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
    .join("\n");
}

export function handlers(deps: Deps): Record<string, Handler> {
  const { sql, queue } = deps;
  const clock = deps.clock ?? (() => new Date());

  return {
    /** Reads what was added to the inbox since the last history ID. */
    async sync(job: Job) {
      const mailbox = String(job.payload.mailbox);
      const { rows } = await sql.query<{ history_id: string | null; needs_reauth: boolean }>(
        "select history_id, needs_reauth from mailroom_mailboxes where email = $1",
        [mailbox],
      );
      const box = rows[0];
      if (!box || box.needs_reauth) return;
      const gmail = await deps.gmailFor(mailbox);
      if (!box.history_id) {
        // First sync: start from now. Old mail is not mailroom's business.
        const profile = await gmail.profile();
        await sql.query("update mailroom_mailboxes set history_id = $2 where email = $1", [mailbox, profile.historyId]);
        return;
      }

      const added: { id: string; threadId: string }[] = [];
      let latest = box.history_id;
      try {
        let pageToken: string | undefined;
        do {
          const page = await gmail.history(box.history_id, pageToken);
          for (const entry of page.history ?? []) {
            for (const { message: added_ } of entry.messagesAdded ?? []) added.push(added_);
          }
          latest = page.historyId;
          pageToken = page.nextPageToken;
        } while (pageToken);
      } catch (error) {
        if (!(error instanceof HistoryGone)) throw error;
        // Gmail no longer has history that old: read the last two days of the
        // inbox instead. Messages already known are skipped by their ID.
        await event(sql, null, "history_gone", { mailbox, historyId: box.history_id });
        let pageToken: string | undefined;
        do {
          const page = await gmail.list("in:inbox newer_than:2d", pageToken);
          added.push(...(page.messages ?? []));
          pageToken = added.length < 500 ? page.nextPageToken : undefined;
        } while (pageToken);
        latest = (await gmail.profile()).historyId;
      }

      for (const found of added) {
        const id = `gmail:${found.id}`;
        const inserted = await sql.query(
          `insert into mailroom_messages (id, source, mailbox, external_id, thread_id, status)
           values ($1, 'gmail', $2, $3, $4, 'received') on conflict (id) do nothing returning id`,
          [id, mailbox, found.id, found.threadId],
        );
        if (inserted.rows.length > 0) {
          await event(sql, id, "received");
          await queue.enqueue("fetch", { messageId: id }, { key: `fetch:${id}` });
        }
      }
      // Saved after the messages, so a crash in between reads them again,
      // and the insert above skips the ones already there.
      await sql.query("update mailroom_mailboxes set history_id = $2 where email = $1", [mailbox, latest]);
    },

    /** Reads the message. Bulk, automatic and own mail stop here. */
    async fetch(job: Job) {
      const row = await message(sql, String(job.payload.messageId));
      if (!row || row.status !== "received") return;
      const gmail = await deps.gmailFor(row.mailbox);
      const email = parseMessage(await gmail.message(row.external_id));
      const fields = {
        sender: email.from,
        subject: email.subject,
        received_at: email.receivedAt,
        link: email.link,
        body: email.text.slice(0, deps.maxEmailChars),
      };
      // The copy that claims the Message-ID first is the one read; the order
      // of the rules below does not change which copy that is.
      const copy = email.messageId ? !(await claimMessageId(sql, row.id, email.messageId)) : false;
      const label = email.labelIds.find((id) => id in SKIP_LABELS);
      const rule = copy
        ? "another copy of an email already read"
        : label
          ? SKIP_LABELS[label]
          : addressOf(email.from) === row.mailbox
            ? "sent by the mailbox itself"
            : email.bulk;
      if (rule) {
        await setStatus(sql, row.id, "skipped", { ...fields, error: null });
        await event(sql, row.id, "skipped", { rule });
        return;
      }
      await setStatus(sql, row.id, "fetched", fields);
      await event(sql, row.id, "fetched");
      await queue.enqueue("triage", { messageId: row.id }, { key: `triage:${row.id}` });
    },

    /** The model decides; a request becomes a proposal. */
    async triage(job: Job, signal: AbortSignal) {
      const row = await message(sql, String(job.payload.messageId));
      if (!row || row.status !== "fetched") return;
      const result = await triage(
        deps.model,
        {
          from: row.sender ?? "",
          to: row.source === "slack" ? (deps.slackTeam ?? "Slack") : row.mailbox,
          subject: row.subject ?? "",
          receivedAt: row.received_at ? new Date(row.received_at) : clock(),
          text: row.body ?? "",
          source: row.source === "slack" ? "slack" : "email",
        },
        { maxChars: deps.maxEmailChars, today: clock(), signal, structuredOutputs: deps.structuredOutputs ?? false },
      );
      await event(sql, row.id, "triaged", {
        actionable: result.actionable,
        category: result.category,
        confidence: result.confidence,
      });
      if (!result.actionable) {
        await setStatus(sql, row.id, "ignored", { triage: result });
        return;
      }
      await setStatus(sql, row.id, "triaged", { triage: result });
      await propose(deps, { ...row, triage: result }, result);
    },
  };
}

/** Turns a triaged email into a proposal, waiting for a person. */
export async function propose(deps: Deps, row: MessageRow, result: Triage): Promise<GuardResult> {
  const clock = deps.clock ?? (() => new Date());
  const today = clock().toISOString().slice(0, 10);
  const input: IssueInput = {
    messageId: row.id,
    teamId: deps.team.id,
    title: (result.title.trim() || row.subject || (row.source === "slack" ? "Slack message" : "Email")).slice(0, 255),
    description: describeIssue(row, result.summary),
    priority: result.priority,
    // A date already past is a misread, or a deadline missed: either way not one to set.
    dueDate: result.dueDate && result.dueDate >= today ? result.dueDate : null,
  };
  const outcome = await deps.guard.call({ tool: TOOL, input, actor: deps.owner, runId: `message:${row.id}` });
  if (outcome.status === "pending_approval") {
    await setStatus(deps.sql, row.id, "proposed", { proposal_id: outcome.proposal.id, error: null });
    await event(deps.sql, row.id, "proposed", { proposalId: outcome.proposal.id });
  } else if (outcome.status === "denied") {
    await setStatus(deps.sql, row.id, "failed", { error: outcome.message });
    await event(deps.sql, row.id, "refused", { reason: outcome.reason, issues: outcome.issues });
  }
  return outcome;
}

async function messageForProposal(sql: Pick<Sql, "query">, proposalId: string): Promise<MessageRow | undefined> {
  const { rows } = await sql.query<MessageRow>("select * from mailroom_messages where proposal_id = $1", [proposalId]);
  return rows[0];
}

/** What an answer from the guard means for the email's row. */
async function settle(deps: Deps, proposalId: string, outcome: GuardResult): Promise<GuardResult> {
  const row = await messageForProposal(deps.sql, proposalId);
  if (!row) return outcome;
  if (outcome.status === "executed") {
    const issue = outcome.output as Issue;
    await setStatus(deps.sql, row.id, "filed", { issue, error: null });
    await event(deps.sql, row.id, "filed", { identifier: issue.identifier, replayed: outcome.replayed ?? false });
  } else if (outcome.status === "failed") {
    await setStatus(deps.sql, row.id, "failed", { error: outcome.error });
    await event(deps.sql, row.id, "failed", { error: outcome.error });
  } else if (outcome.status === "denied" && outcome.reason === "rejected_by_user") {
    await setStatus(deps.sql, row.id, "rejected");
    await event(deps.sql, row.id, "rejected", { by: deps.owner });
  } else if (outcome.status === "denied" && outcome.reason === "expired") {
    await setStatus(deps.sql, row.id, "expired");
    await event(deps.sql, row.id, "expired");
  }
  return outcome;
}

export async function approve(deps: Deps, proposalId: string, digest: string): Promise<GuardResult> {
  return settle(deps, proposalId, await deps.guard.approve({ proposalId, actor: deps.owner, digest }));
}

export async function reject(deps: Deps, proposalId: string): Promise<GuardResult> {
  return settle(deps, proposalId, await deps.guard.reject({ proposalId, actor: deps.owner }));
}

export async function retry(deps: Deps, proposalId: string): Promise<GuardResult> {
  return settle(deps, proposalId, await deps.guard.retry({ proposalId, actor: deps.owner }));
}

export const editSchema = issueInput.pick({ title: true, description: true, priority: true, dueDate: true });

/**
 * The person changed the issue before approving it. The first proposal is
 * rejected and a new one, with exactly what they submitted, is approved:
 * what runs is what they saw.
 */
export async function editAndApprove(deps: Deps, proposalId: string, changes: z.input<typeof editSchema>): Promise<GuardResult> {
  const original: Proposal | undefined = await deps.guard.get(proposalId);
  if (!original) return { status: "denied", reason: "not_found", message: "There is no such proposal." };
  if (original.status !== "pending") {
    return { status: "denied", reason: "stale", message: "This proposal is no longer waiting for an answer." };
  }
  const parsed = editSchema.safeParse(changes);
  if (!parsed.success) {
    return { status: "denied", reason: "invalid_input", message: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }
  const input = { ...(original.input as IssueInput), ...parsed.data };
  await deps.guard.reject({ proposalId, actor: deps.owner });
  const next = await deps.guard.call({ tool: TOOL, input, actor: deps.owner, runId: original.runId });
  if (next.status !== "pending_approval") return next;
  await deps.sql.query("update mailroom_messages set proposal_id = $2, updated_at = now() where proposal_id = $1", [
    proposalId,
    next.proposal.id,
  ]);
  await event(deps.sql, (original.input as IssueInput).messageId, "edited", { from: proposalId, to: next.proposal.id });
  return approve(deps, next.proposal.id, next.proposal.digest);
}

/** A job that ran out of attempts leaves its message marked failed, with the reason. */
export async function onDeadJob(sql: Pick<Sql, "query">, job: Job, error: unknown): Promise<void> {
  const messageId = job.payload.messageId;
  if (typeof messageId !== "string") return;
  const reason = error instanceof Error ? error.message : String(error);
  await setStatus(sql, messageId, "failed", { error: `${job.kind}: ${reason}` });
  await event(sql, messageId, "failed", { step: job.kind, error: reason });
}
