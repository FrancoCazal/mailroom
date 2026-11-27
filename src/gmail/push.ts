import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";

/**
 * Gmail's push notifications arrive through a Pub/Sub push subscription: a
 * POST with a Google-signed token. The endpoint is public, so the token is
 * what makes a notification real: signed by Google, for this endpoint's
 * audience, on behalf of the service account the subscription was set up
 * with. A notification carries no mail, only "something changed since this
 * history ID"; mailroom answers it by reading the history itself.
 */

const GOOGLE_CERTS = new URL("https://www.googleapis.com/oauth2/v3/certs");
let googleKeys: JWTVerifyGetKey | undefined;

export interface PushCheck {
  audience: string;
  serviceAccount: string;
  /** Google's signing keys by default; a local set in tests. */
  keys?: JWTVerifyGetKey;
}

export class PushRejected extends Error {}

export async function verifyPush(authorization: string | undefined, check: PushCheck): Promise<void> {
  const token = /^Bearer (.+)$/.exec(authorization ?? "")?.[1];
  if (!token) throw new PushRejected("No bearer token.");
  googleKeys ??= createRemoteJWKSet(GOOGLE_CERTS);
  let payload;
  try {
    ({ payload } = await jwtVerify(token, check.keys ?? googleKeys, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: check.audience,
    }));
  } catch (error) {
    throw new PushRejected(`The token did not verify: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (payload.email !== check.serviceAccount || payload.email_verified !== true) {
    throw new PushRejected("The token is not from the push subscription's service account.");
  }
}

export interface Notification {
  emailAddress: string;
  historyId: string;
}

/** The notification inside a Pub/Sub push body. */
export function readNotification(body: unknown): Notification {
  const data = (body as { message?: { data?: unknown } } | undefined)?.message?.data;
  if (typeof data !== "string") throw new PushRejected("Not a Pub/Sub push body.");
  const parsed = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as Partial<Notification>;
  if (typeof parsed.emailAddress !== "string" || parsed.historyId === undefined) {
    throw new PushRejected("Not a Gmail notification.");
  }
  return { emailAddress: parsed.emailAddress.toLowerCase(), historyId: String(parsed.historyId) };
}
