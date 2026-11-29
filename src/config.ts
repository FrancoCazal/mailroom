import { z } from "zod";

/**
 * Everything mailroom needs, from the environment. Secrets stay in the
 * environment; nothing here is written to disk.
 */

/** A variable left empty in .env is one not set. */
const empty = (value: unknown) => (value === "" ? undefined : value);

const schema = z.object({
  DATABASE_URL: z.string().min(1).describe("Postgres connection string"),
  /** 32 bytes, base64: encrypts the Gmail refresh token at rest. `mailroom secret` makes one. */
  MAILROOM_SECRET: z
    .string()
    .refine((value) => Buffer.from(value, "base64").length === 32, "32 bytes in base64: run `mailroom secret`"),
  /** Who approves: the name on every decision. */
  MAILROOM_OWNER: z.string().min(1).default("owner"),
  /** The approval page's password. */
  MAILROOM_UI_TOKEN: z.string().min(24, "at least 24 characters"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(4340),
  /** The address people and Google reach mailroom at, for the OAuth callback and the push endpoint. */
  PUBLIC_URL: z.string().url().default("http://127.0.0.1:4340"),

  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  /** `poll` asks Gmail for news every GMAIL_POLL_SECONDS; `push` waits for
   *  Pub/Sub, which needs a public URL. */
  GMAIL_MODE: z.enum(["poll", "push"]).default("poll"),
  GMAIL_POLL_SECONDS: z.coerce.number().int().min(15).default(60),
  /** For push: `projects/<project>/topics/<topic>`, which Gmail publishes to. */
  GMAIL_PUBSUB_TOPIC: z.string().optional(),
  /** For push: the service account Pub/Sub signs its requests as. */
  GMAIL_PUSH_SERVICE_ACCOUNT: z.string().email().optional(),
  /** For push: the audience the push subscription puts in its token. Default: the push endpoint's URL. */
  GMAIL_PUSH_AUDIENCE: z.string().optional(),

  LINEAR_API_KEY: z.string().min(1),
  /** The team new issues go to, by key, such as ENG. */
  LINEAR_TEAM_KEY: z.string().min(1),

  /** Any OpenAI-compatible endpoint: NVIDIA's catalog, OpenAI, a local server. */
  MODEL_BASE_URL: z.string().url(),
  MODEL_API_KEY: z.string().min(1),
  MODEL_NAME: z.string().min(1),
  /** Send the triage schema as a JSON schema, for providers that support
   *  structured outputs; otherwise plain JSON mode. */
  MODEL_JSON_SCHEMA: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /** How many characters of an email reach the model. */
  MODEL_MAX_EMAIL_CHARS: z.coerce.number().int().min(500).default(6000),

  /** Slack as a second source, over Socket Mode: both tokens, or neither. */
  SLACK_BOT_TOKEN: z.preprocess(empty, z.string().startsWith("xoxb-", "the Bot User OAuth Token, xoxb-...").optional()),
  SLACK_APP_TOKEN: z.preprocess(empty, z.string().startsWith("xapp-", "an app-level token with connections:write, xapp-...").optional()),
  /** Channels to read, by name or ID, comma-separated; empty reads every channel the bot is in. */
  SLACK_CHANNELS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    ),

  /** Days a proposal waits for an answer before it expires. */
  APPROVAL_DAYS: z.coerce.number().int().min(1).max(60).default(7),
});

export type Config = z.output<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`The environment is missing or has wrong values:\n${issues.join("\n")}`);
  }
  const config = result.data;
  if (config.GMAIL_MODE === "push" && (!config.GMAIL_PUBSUB_TOPIC || !config.GMAIL_PUSH_SERVICE_ACCOUNT)) {
    throw new Error("GMAIL_MODE=push needs GMAIL_PUBSUB_TOPIC and GMAIL_PUSH_SERVICE_ACCOUNT.");
  }
  if (Boolean(config.SLACK_BOT_TOKEN) !== Boolean(config.SLACK_APP_TOKEN)) {
    throw new Error("Slack needs both SLACK_BOT_TOKEN (xoxb-) and SLACK_APP_TOKEN (xapp-), or neither.");
  }
  return config;
}
