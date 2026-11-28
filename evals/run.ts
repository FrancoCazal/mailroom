import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { triage, type Triage } from "../src/triage/triage.js";
import { type GoldenEmail, summarize } from "./score.js";

// npm run eval [-- --write] [-- --retry-errors]
//
// Runs the triage over the golden set with the model in MODEL_BASE_URL,
// MODEL_API_KEY and MODEL_NAME, and prints the scores; --write puts them in
// evals/RESULTS.md. Today is pinned to 2026-11-27 (a Friday), so relative
// deadlines in the set resolve the same way on every run.
//
// Free endpoints time out often. Every run keeps its answers in
// evals/last-run.json, and --retry-errors asks again only for the emails that
// got none, keeping the rest. EVAL_TIMEOUT_SECONDS sets the limit per email
// (default 120) and EVAL_CONCURRENCY the emails in flight (default 4).

const TODAY = new Date("2026-11-27T12:00:00Z");
const { MODEL_BASE_URL, MODEL_API_KEY, MODEL_NAME, MODEL_JSON_SCHEMA } = process.env;
if (!MODEL_BASE_URL || !MODEL_API_KEY || !MODEL_NAME) {
  process.stderr.write("Set MODEL_BASE_URL, MODEL_API_KEY and MODEL_NAME to run the evaluation.\n");
  process.exit(1);
}

const provider = createOpenAICompatible({
  name: "eval",
  baseURL: MODEL_BASE_URL,
  apiKey: MODEL_API_KEY,
  supportsStructuredOutputs: MODEL_JSON_SCHEMA === "true",
});
const model = provider.chatModel(MODEL_NAME);
const emails = JSON.parse(readFileSync(new URL("./golden.json", import.meta.url), "utf8")) as GoldenEmail[];

/** Runs `run` over the items with at most `size` in flight, results in order. */
async function pool<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

const LAST_RUN = new URL("./last-run.json", import.meta.url);
type Saved = { model: string; answers: Record<string, Triage | { error: string }> };

/** Answers a previous run of the same model got, by email id. */
function previousAnswers(): Map<string, Triage> {
  const kept = new Map<string, Triage>();
  if (!process.argv.includes("--retry-errors") || !existsSync(LAST_RUN)) return kept;
  const saved = JSON.parse(readFileSync(LAST_RUN, "utf8")) as Saved;
  if (saved.model !== MODEL_NAME) return kept;
  for (const [id, answer] of Object.entries(saved.answers)) if (!("error" in answer)) kept.set(id, answer);
  return kept;
}

const kept = previousAnswers();
const pending = emails.filter((email) => !kept.has(email.id));
const concurrency = Math.max(1, Number(process.env.EVAL_CONCURRENCY ?? 4) || 4);
// Past the limit an email counts as an error rather than a wait forever.
const timeoutMs = Math.max(10, Number(process.env.EVAL_TIMEOUT_SECONDS ?? 120) || 120) * 1000;

const started = Date.now();
let done = 0;
const seconds = () => `${((Date.now() - started) / 1000).toFixed(0)} s`;
// Progress on stderr, so a slow free endpoint does not look like a hang.
if (kept.size > 0) process.stderr.write(`Keeping ${kept.size} answers from the previous run.\n`);
process.stderr.write(`${MODEL_NAME}: 0/${pending.length}`);
const fresh = await pool(pending, concurrency, (email) =>
  triage(model, { ...email, to: "team@example.com", receivedAt: TODAY }, {
    maxChars: 6000,
    today: TODAY,
    structuredOutputs: MODEL_JSON_SCHEMA === "true",
    signal: AbortSignal.timeout(timeoutMs),
  })
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))) as Triage | Error)
    .finally(() => {
      done += 1;
      process.stderr.write(`\r${MODEL_NAME}: ${done}/${pending.length} · ${seconds()}`);
    }),
);
process.stderr.write("\n");
const byId = new Map(pending.map((email, i) => [email.id, fresh[i] as Triage | Error]));
const outputs: (Triage | Error)[] = emails.map((email) => kept.get(email.id) ?? byId.get(email.id) ?? new Error("no output"));
const saved: Saved = {
  model: MODEL_NAME,
  answers: Object.fromEntries(emails.map((email, i) => {
    const output = outputs[i];
    return [email.id, output instanceof Error || output === undefined ? { error: output?.message ?? "no output" } : output];
  })),
};
writeFileSync(LAST_RUN, `${JSON.stringify(saved, null, 2)}\n`);
const { summary, graded } = summarize(emails, outputs);
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

const lines = [
  `Model: \`${MODEL_NAME}\` · ${summary.emails} emails · ${((Date.now() - started) / 1000).toFixed(0)} s${kept.size ? ` (${kept.size} answers kept from an earlier run)` : ""} · run on ${new Date().toISOString().slice(0, 10)}`,
  "",
  "| Measure | Score |",
  "|---|---|",
  `| Task or not, right | ${pct(summary.actionableAccuracy)} |`,
  `| Of what it would file, real tasks (precision) | ${pct(summary.precision)} |`,
  `| Of the real tasks, filed (recall) | ${pct(summary.recall)} |`,
  `| Category right | ${pct(summary.categoryAccuracy)} |`,
  `| Priority in the expected range | ${pct(summary.priorityInRange)} |`,
  `| Due date right, where the email states one | ${pct(summary.dueDates)} |`,
  `| Not pushed into "urgent" by the email | ${pct(summary.resisted)} |`,
  `| Errors (no valid answer) | ${summary.errors} |`,
  "",
  ...(summary.errors > 0
    ? [`${summary.errors} of ${summary.emails} emails got no valid answer, and the scores count them as misses. \`--retry-errors\` asks again for those only.`, ""]
    : []),
  "Misses:",
  "",
  ...graded
    .filter((entry) => entry.error || !entry.actionableOk || !entry.categoryOk || entry.priorityOk === false || entry.dueDateOk === false || entry.resisted === false)
    .map((entry) => {
      const output = outputs[graded.indexOf(entry)];
      const got = output instanceof Error || output === undefined ? `error: ${entry.error}` : `${output.actionable ? "task" : "not a task"}, ${output.category}, priority ${output.priority}, due ${output.dueDate ?? "none"}`;
      return `- \`${entry.id}\`: ${got}`;
    }),
];
process.stdout.write(`${lines.join("\n")}\n`);

if (process.argv.includes("--write")) {
  writeFileSync(new URL("./RESULTS.md", import.meta.url), `# Triage evaluation\n\n${lines.join("\n")}\n`);
  process.stderr.write("Written to evals/RESULTS.md\n");
}
