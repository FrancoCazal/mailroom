import { readFileSync, writeFileSync } from "node:fs";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { triage, type Triage } from "../src/triage/triage.js";
import { type GoldenEmail, summarize } from "./score.js";

// npm run eval [-- --write]
//
// Runs the triage over the golden set with the model in MODEL_BASE_URL,
// MODEL_API_KEY and MODEL_NAME, and prints the scores; --write puts them in
// evals/RESULTS.md. Today is pinned to 2026-11-27 (a Friday), so relative
// deadlines in the set resolve the same way on every run.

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

const started = Date.now();
let done = 0;
// Progress on stderr, so a slow free endpoint does not look like a hang. Each
// email gets two minutes; past that it counts as an error, not a wait forever.
// EVAL_CONCURRENCY: emails in flight at once; lower it if the endpoint answers 429.
const concurrency = Math.max(1, Number(process.env.EVAL_CONCURRENCY ?? 4) || 4);
const seconds = () => `${((Date.now() - started) / 1000).toFixed(0)} s`;
process.stderr.write(`${MODEL_NAME}: 0/${emails.length}`);
const outputs = await pool(emails, concurrency, (email) =>
  triage(model, { ...email, to: "team@example.com", receivedAt: TODAY }, {
    maxChars: 6000,
    today: TODAY,
    structuredOutputs: MODEL_JSON_SCHEMA === "true",
    signal: AbortSignal.timeout(120_000),
  })
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))) as Triage | Error)
    .finally(() => {
      done += 1;
      process.stderr.write(`\r${MODEL_NAME}: ${done}/${emails.length} · ${seconds()}`);
    }),
);
process.stderr.write("\n");
const { summary, graded } = summarize(emails, outputs);
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

const lines = [
  `Model: \`${MODEL_NAME}\` · ${summary.emails} emails · ${((Date.now() - started) / 1000).toFixed(0)} s · run on ${new Date().toISOString().slice(0, 10)}`,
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
