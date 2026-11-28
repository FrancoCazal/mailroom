import type { GmailMessage, GmailPart } from "./api.js";

/**
 * A Gmail message as mailroom reads it: who, what, when, the text, and the
 * signals that it was sent by a machine to many people.
 */

export interface Email {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  receivedAt: Date;
  text: string;
  labelIds: string[];
  /** The Message-ID header: the same in every copy of one email. */
  messageId?: string;
  /** Why this is bulk or automatic mail, when its headers say so. */
  bulk?: string;
  link: string;
}

function header(part: GmailPart | undefined, name: string): string | undefined {
  const lower = name.toLowerCase();
  return part?.headers?.find((entry) => entry.name.toLowerCase() === lower)?.value;
}

const decode = (data: string) => Buffer.from(data, "base64url").toString("utf8");

function findPart(part: GmailPart | undefined, mimeType: string): GmailPart | undefined {
  if (!part) return undefined;
  if (part.mimeType === mimeType && part.body?.data && !part.filename) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, mimeType);
    if (found) return found;
  }
  return undefined;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** Text out of an HTML-only email: good enough to read, not to render. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#?[a-z0-9]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match)
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Mail the headers mark as bulk or automatic: newsletters, lists, auto-replies. */
export function bulkReason(payload: GmailPart | undefined): string | undefined {
  if (header(payload, "List-Unsubscribe")) return "newsletter or mailing list (List-Unsubscribe)";
  const precedence = header(payload, "Precedence")?.toLowerCase();
  if (precedence === "bulk" || precedence === "list" || precedence === "junk") return `bulk mail (Precedence: ${precedence})`;
  const auto = header(payload, "Auto-Submitted")?.toLowerCase();
  if (auto && auto !== "no") return `automatic message (Auto-Submitted: ${auto})`;
  return undefined;
}

export function parseMessage(message: GmailMessage): Email {
  const payload = message.payload;
  const plain = findPart(payload, "text/plain");
  const html = plain ? undefined : findPart(payload, "text/html");
  const text = plain?.body?.data ? decode(plain.body.data) : html?.body?.data ? htmlToText(decode(html.body.data)) : (message.snippet ?? "");
  const bulk = bulkReason(payload);
  const messageId = header(payload, "Message-ID")?.trim();
  return {
    id: message.id,
    threadId: message.threadId,
    from: header(payload, "From") ?? "",
    to: header(payload, "To") ?? "",
    subject: header(payload, "Subject") ?? "(no subject)",
    receivedAt: new Date(Number(message.internalDate ?? Date.now())),
    text: text.replace(/\r\n/g, "\n").trim(),
    labelIds: message.labelIds ?? [],
    ...(messageId ? { messageId } : {}),
    ...(bulk ? { bulk } : {}),
    link: `https://mail.google.com/mail/u/0/#all/${message.id}`,
  };
}

/** The address in "Ana Pérez <ana@example.com>". */
export function addressOf(from: string): string {
  return (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
}
