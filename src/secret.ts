import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The Gmail refresh token is the one secret mailroom keeps: it reads the
 * whole inbox. It is stored encrypted with AES-256-GCM under MAILROOM_SECRET,
 * so a copy of the database alone does not open the mailbox, and a changed
 * ciphertext fails to decrypt instead of decrypting to something else.
 */

const VERSION = "v1";

export function encrypt(plain: string, secretBase64: string): string {
  const key = Buffer.from(secretBase64, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), body.toString("base64url"), tag.toString("base64url")].join(".");
}

export function decrypt(sealed: string, secretBase64: string): string {
  const [version, iv, body, tag] = sealed.split(".");
  if (version !== VERSION || !iv || !body || !tag) throw new Error("Not a value mailroom encrypted.");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(secretBase64, "base64"), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

/** An HMAC, for values the browser carries and gives back, such as the OAuth state. */
export function sign(value: string, secretBase64: string): string {
  const mac = createHmac("sha256", Buffer.from(secretBase64, "base64")).update(value).digest("base64url");
  return `${value}.${mac}`;
}

export function unsign(signed: string, secretBase64: string): string | undefined {
  const cut = signed.lastIndexOf(".");
  if (cut <= 0) return undefined;
  const value = signed.slice(0, cut);
  const expected = Buffer.from(sign(value, secretBase64).slice(cut + 1));
  const given = Buffer.from(signed.slice(cut + 1));
  return expected.length === given.length && timingSafeEqual(expected, given) ? value : undefined;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = createHmac("sha256", "compare").update(a).digest();
  const right = createHmac("sha256", "compare").update(b).digest();
  return timingSafeEqual(left, right);
}

export function newSecret(): string {
  return randomBytes(32).toString("base64");
}
