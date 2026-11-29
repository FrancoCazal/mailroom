/**
 * Socket Mode: mailroom opens a WebSocket to Slack and events arrive on it, so
 * it needs no public address. Each event is acknowledged with its envelope ID
 * only after it is stored; one that is not acknowledged, Slack sends again.
 * Slack refreshes connections every few hours and announces it with a
 * "disconnect" message; any closed connection is reopened, with a backoff.
 */

import { SlackRefused } from "./api.js";

export interface EventsApiPayload {
  team_id?: string;
  event_id?: string;
  event?: Record<string, unknown>;
}

export interface SocketOptions {
  /** A fresh wss:// URL from apps.connections.open. */
  open(): Promise<string>;
  /** Store the event; resolve once it is safe to acknowledge. */
  onEvent(payload: EventsApiPayload): Promise<void>;
  log(message: string): void;
  /** Called with true on each hello, false when a connection ends, and the reason when Slack refused for good. */
  onState?(connected: boolean, stopped?: string): void;
  signal: AbortSignal;
  /** Milliseconds before reconnecting, by attempt; tests shorten it. */
  backoffMs?(attempt: number): number;
}

const defaultBackoff = (attempt: number) => Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));

/** Runs until the signal aborts. The first connection's failure is thrown, so bad tokens stop the start. */
export async function runSocket(options: SocketOptions): Promise<{ done: Promise<void> }> {
  const backoff = options.backoffMs ?? defaultBackoff;
  let failures = 0;

  const once = (url: string) =>
    new Promise<void>((resolve) => {
      const ws = new WebSocket(url);
      let greeted = false;
      const end = (closed: CloseEvent) => {
        if (!options.signal.aborted) {
          options.log(
            `slack: the connection closed (${closed.code}${closed.reason ? `, ${closed.reason}` : ""})${greeted ? "" : " before Slack said hello"}; opening another`,
          );
        }
        options.onState?.(false);
        options.signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => ws.close(1000, "mailroom is stopping");
      options.signal.addEventListener("abort", abort, { once: true });
      ws.addEventListener("close", end, { once: true });
      ws.addEventListener("error", () => {
        // A close follows every error; the close ends this connection.
      });
      ws.addEventListener("message", (message) => {
        let frame: { type?: string; envelope_id?: string; payload?: EventsApiPayload; reason?: string };
        try {
          frame = JSON.parse(String(message.data)) as typeof frame;
        } catch {
          return;
        }
        if (frame.type === "hello") {
          greeted = true;
          failures = 0;
          options.log("slack: connected");
          options.onState?.(true);
          return;
        }
        if (frame.type === "disconnect") {
          // "warning" comes about ten seconds before the end; the other reasons
          // mean now. Either way a new connection takes over.
          if (frame.reason !== "warning") ws.close(1000, `disconnect: ${frame.reason ?? "unknown"}`);
          return;
        }
        const envelope = frame.envelope_id;
        if (!envelope) return;
        if (frame.type !== "events_api") {
          // Nothing else is subscribed; acknowledge so Slack does not resend it.
          ws.send(JSON.stringify({ envelope_id: envelope }));
          return;
        }
        options.onEvent(frame.payload ?? {}).then(
          () => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ envelope_id: envelope }));
          },
          (error: unknown) => options.log(`slack: an event was not stored, Slack will send it again: ${String(error)}`),
        );
      });
    });

  // The first URL comes before returning, so a wrong token fails the start.
  let url: string | undefined = await options.open();

  const done = (async () => {
    while (!options.signal.aborted) {
      try {
        url ??= await options.open();
        await once(url);
      } catch (error) {
        if (error instanceof SlackRefused) {
          // A revoked token or Socket Mode turned off: retrying will not help.
          options.log(`slack: stopped reading, ${error.message}`);
          options.onState?.(false, error.message);
          return;
        }
        options.log(`slack: could not connect: ${String(error)}`);
      }
      url = undefined;
      if (options.signal.aborted) break;
      const wait = backoff(failures++);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        options.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  })();
  return { done };
}
