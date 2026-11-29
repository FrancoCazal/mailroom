/**
 * The few Slack Web API methods mailroom uses. Two tokens: the bot token
 * (xoxb-) reads users, channels and permalinks; the app-level token (xapp-)
 * opens Socket Mode connections and nothing else.
 */

export interface SlackIdentity {
  /** The bot's own user, whose messages are never read. */
  userId: string;
  botId: string | undefined;
  teamId: string;
  team: string;
}

export interface SlackUser {
  name: string;
  isBot: boolean;
}

export interface SlackApi {
  identity(): Promise<SlackIdentity>;
  /** A fresh WebSocket URL for Socket Mode; each one is used once. */
  openConnection(): Promise<string>;
  user(id: string): Promise<SlackUser>;
  channel(id: string): Promise<{ name: string; isPrivate: boolean }>;
  permalink(channel: string, ts: string): Promise<string>;
}

/** Slack said no in a way waiting will not fix: a revoked token, a missing scope. */
export class SlackRefused extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
  ) {
    super(`Slack refused ${method}: ${code}`);
  }
}

/** Errors that mean the token or the app's settings are wrong, not that Slack is busy. */
const FOR_GOOD = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "missing_scope",
  "not_allowed_token_type",
  "no_permission",
  "team_access_not_granted",
]);

export function slackClient(tokens: { bot: string; app: string }, base = "https://slack.com/api"): SlackApi {
  async function call<T>(method: string, token: string, params: Record<string, string> = {}): Promise<T> {
    const response = await fetch(`${base}/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 429) {
      throw new Error(`Slack is rate limiting ${method}; retry after ${response.headers.get("retry-after") ?? "?"} s`);
    }
    if (!response.ok) throw new Error(`Slack answered ${method} with HTTP ${response.status}`);
    const body = (await response.json()) as { ok: boolean; error?: string } & T;
    if (!body.ok) {
      const code = body.error ?? "unknown_error";
      if (FOR_GOOD.has(code)) throw new SlackRefused(method, code);
      throw new Error(`Slack answered ${method} with ${code}`);
    }
    return body;
  }

  // Names change rarely; one lookup per user and channel per process is plenty.
  const users = new Map<string, SlackUser>();
  const channels = new Map<string, { name: string; isPrivate: boolean }>();

  return {
    async identity() {
      const auth = await call<{ user_id: string; bot_id?: string; team_id: string; team: string }>("auth.test", tokens.bot);
      return { userId: auth.user_id, botId: auth.bot_id, teamId: auth.team_id, team: auth.team };
    },
    async openConnection() {
      return (await call<{ url: string }>("apps.connections.open", tokens.app)).url;
    },
    async user(id) {
      const known = users.get(id);
      if (known) return known;
      const { user } = await call<{
        user: { name: string; real_name?: string; is_bot?: boolean; profile?: { display_name?: string; real_name?: string } };
      }>("users.info", tokens.bot, { user: id });
      const shown = user.profile?.real_name || user.real_name || user.profile?.display_name || user.name;
      const found = { name: shown === user.name ? `@${user.name}` : `${shown} (@${user.name})`, isBot: user.is_bot ?? false };
      users.set(id, found);
      return found;
    },
    async channel(id) {
      const known = channels.get(id);
      if (known) return known;
      const { channel } = await call<{ channel: { name: string; is_private?: boolean } }>("conversations.info", tokens.bot, { channel: id });
      const found = { name: channel.name, isPrivate: channel.is_private ?? false };
      channels.set(id, found);
      return found;
    },
    async permalink(channel, ts) {
      return (await call<{ permalink: string }>("chat.getPermalink", tokens.bot, { channel, message_ts: ts })).permalink;
    },
  };
}

/**
 * Slack's markup as a person reads it: <@U1> becomes @Name, <#C1|general>
 * becomes #general, <https://x|label> becomes "label (https://x)".
 */
export async function plainText(text: string, userName: (id: string) => Promise<string>): Promise<string> {
  const ids = [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((match) => match[1] as string))];
  const names = new Map<string, string>();
  for (const id of ids) names.set(id, await userName(id).catch(() => id));
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${(names.get(id) ?? id).replace(/^@/, "").replace(/ \(@.*\)$/, "")}`)
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]*)>/g, "$1")
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(mailto:[^|>]+)\|([^>]+)>/g, "$2")
    .replace(/<(https?:\/\/[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** A message's ts, seconds and microseconds since the epoch, as a date. */
export function dateOfTs(ts: string): Date {
  return new Date(Math.round(Number(ts) * 1000));
}
