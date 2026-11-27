import type { Sql } from "./db.js";

/**
 * A job queue in Postgres. A worker claims a due job with
 * `FOR UPDATE SKIP LOCKED`, so two workers never take the same one, and holds
 * it for a lease: a worker that dies mid-job leaves it to be claimed again
 * when the lease runs out. A failed job waits longer each time, and after its
 * last attempt it is kept as dead, with its error, for someone to read.
 */

export interface Job<P = Record<string, unknown>> {
  id: string;
  kind: string;
  key: string | null;
  payload: P;
  attempts: number;
  maxAttempts: number;
}

export interface EnqueueOptions {
  /** One queued job per key: a second enqueue with the same key is dropped. */
  key?: string;
  runAt?: Date;
  maxAttempts?: number;
}

export type Handler = (job: Job, signal: AbortSignal) => Promise<void>;

/** Seconds before attempt n+1: 30 s, 1 min, 2 min… up to 30 min. */
export function backoffMs(attempts: number): number {
  return Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));
}

interface Row {
  id: string;
  kind: string;
  key: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export class Queue {
  constructor(
    private readonly sql: Sql,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Adds a job. Resolves true when it was added, false when a job with the same key was already queued. */
  async enqueue(kind: string, payload: Record<string, unknown> = {}, options: EnqueueOptions = {}): Promise<boolean> {
    const { rows } = await this.sql.query<{ id: string }>(
      `insert into mailroom_jobs (kind, key, payload, run_at, max_attempts)
       values ($1, $2, $3, $4, $5)
       on conflict (key) where state = 'queued' do nothing
       returning id`,
      [kind, options.key ?? null, JSON.stringify(payload), options.runAt ?? this.clock(), options.maxAttempts ?? 6],
    );
    return rows.length > 0;
  }

  /** Takes the next due job and leases it. */
  async claim(leaseMs = 5 * 60_000): Promise<Job | undefined> {
    const now = this.clock();
    const { rows } = await this.sql.query<Row>(
      `update mailroom_jobs set state = 'running', attempts = attempts + 1, locked_until = $2
       where id = (
         select id from mailroom_jobs
         where (state = 'queued' and run_at <= $1) or (state = 'running' and locked_until < $1)
         order by run_at, id
         limit 1
         for update skip locked
       )
       returning id, kind, key, payload, attempts, max_attempts`,
      [now, new Date(now.getTime() + leaseMs)],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: String(row.id),
      kind: row.kind,
      key: row.key,
      payload: typeof row.payload === "string" ? (JSON.parse(row.payload) as Record<string, unknown>) : row.payload,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
    };
  }

  async complete(job: Job): Promise<void> {
    await this.sql.query(
      "update mailroom_jobs set state = 'done', finished_at = $2, locked_until = null where id = $1",
      [job.id, this.clock()],
    );
  }

  /** Schedules another attempt, or keeps the job as dead after its last one. */
  async fail(job: Job, error: unknown): Promise<"retry" | "dead"> {
    const message = error instanceof Error ? error.message : String(error);
    const now = this.clock();
    if (job.attempts >= job.maxAttempts) {
      await this.sql.query(
        "update mailroom_jobs set state = 'dead', last_error = $2, finished_at = $3, locked_until = null where id = $1",
        [job.id, message, now],
      );
      return "dead";
    }
    // Back in the queue, unless a job with its key was queued meanwhile:
    // then that one does the work, and this one is merged into it.
    await this.sql.query(
      `update mailroom_jobs set
         state = case when key is not null and exists (
           select 1 from mailroom_jobs other where other.key = mailroom_jobs.key and other.state = 'queued' and other.id <> mailroom_jobs.id
         ) then 'done' else 'queued' end,
         run_at = $3, last_error = $2, locked_until = null
       where id = $1`,
      [job.id, message, new Date(now.getTime() + backoffMs(job.attempts))],
    );
    return "retry";
  }

  /** Jobs that ran out of attempts, newest first. */
  async dead(limit = 20): Promise<{ id: string; kind: string; key: string | null; lastError: string | null }[]> {
    const { rows } = await this.sql.query<{ id: string; kind: string; key: string | null; last_error: string | null }>(
      "select id, kind, key, last_error from mailroom_jobs where state = 'dead' order by finished_at desc limit $1",
      [limit],
    );
    return rows.map((row) => ({ id: String(row.id), kind: row.kind, key: row.key, lastError: row.last_error }));
  }
}

export interface WorkerOptions {
  handlers: Record<string, Handler>;
  /** How long to wait when nothing is due. */
  idleMs?: number;
  onError?: (job: Job, error: unknown, outcome: "retry" | "dead") => void;
}

/** Runs one job, if one is due. Resolves whether it ran one. */
export async function runOne(queue: Queue, options: WorkerOptions, signal: AbortSignal = new AbortController().signal): Promise<boolean> {
  const job = await queue.claim();
  if (!job) return false;
  const handler = options.handlers[job.kind];
  try {
    if (!handler) throw new Error(`No handler for jobs of kind "${job.kind}".`);
    await handler(job, signal);
    await queue.complete(job);
  } catch (error) {
    const outcome = await queue.fail(job, error);
    options.onError?.(job, error, outcome);
  }
  return true;
}

/** Runs every due job until none is left. For tests and for a one-off drain. */
export async function drain(queue: Queue, options: WorkerOptions, max = 1000): Promise<number> {
  let ran = 0;
  while (ran < max && (await runOne(queue, options))) ran += 1;
  return ran;
}

/** The worker loop. Resolves when the signal aborts. */
export async function work(queue: Queue, options: WorkerOptions, signal: AbortSignal): Promise<void> {
  const idleMs = options.idleMs ?? 1000;
  while (!signal.aborted) {
    const ran = await runOne(queue, options, signal).catch((error: unknown) => {
      process.stderr.write(`[mailroom] worker: ${error instanceof Error ? error.message : String(error)}\n`);
      return false;
    });
    if (!ran) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, idleMs);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}
