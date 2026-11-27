import { createHash, randomBytes } from "node:crypto";

/**
 * Google OAuth for one Gmail account: the authorization code flow with PKCE,
 * offline access for a refresh token, and one scope, read-only. mailroom
 * never sends, deletes or labels mail, so it never asks to.
 */

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export interface GoogleEndpoints {
  auth: string;
  token: string;
  gmail: string;
}

export const GOOGLE: GoogleEndpoints = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  gmail: "https://gmail.googleapis.com/gmail/v1/users/me",
};

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizationUrl(client: OAuthClient, state: string, challenge: string, endpoints = GOOGLE): string {
  const url = new URL(endpoints.auth);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    // A refresh token, so the inbox is read while nobody is logged in.
    access_type: "offline",
    // Ask every time: Google returns a refresh token only on consent.
    prompt: "consent",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export interface Tokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope: string;
}

/** Google said the refresh token is no longer good: revoked, or expired, as
 *  it is after 7 days for an app in testing. Only a new consent fixes it. */
export class ReauthRequired extends Error {}

async function tokenRequest(body: Record<string, string>, endpoints: GoogleEndpoints): Promise<Tokens> {
  const response = await fetch(endpoints.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (json.error === "invalid_grant") throw new ReauthRequired("Google no longer accepts the saved authorization.");
    throw new Error(`Google's token endpoint answered ${response.status}: ${String(json.error_description ?? json.error ?? "")}`);
  }
  return {
    accessToken: String(json.access_token),
    ...(typeof json.refresh_token === "string" ? { refreshToken: json.refresh_token } : {}),
    expiresAt: Date.now() + Number(json.expires_in ?? 3600) * 1000,
    scope: String(json.scope ?? ""),
  };
}

export async function exchangeCode(client: OAuthClient, code: string, verifier: string, endpoints = GOOGLE): Promise<Tokens> {
  return tokenRequest(
    {
      grant_type: "authorization_code",
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: client.redirectUri,
      code_verifier: verifier,
    },
    endpoints,
  );
}

export async function refresh(client: OAuthClient, refreshToken: string, endpoints = GOOGLE): Promise<Tokens> {
  return tokenRequest(
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    },
    endpoints,
  );
}

/** With granular consent, a person can untick a scope; the grant then lacks it. */
export function grantedGmail(tokens: Tokens): boolean {
  return tokens.scope.split(" ").includes(GMAIL_SCOPE);
}

/** An access token that refreshes itself a minute before it expires. */
export function accessTokens(client: OAuthClient, refreshToken: string, endpoints = GOOGLE): () => Promise<string> {
  let current: Tokens | undefined;
  let pending: Promise<Tokens> | undefined;
  return async () => {
    if (current && current.expiresAt - Date.now() > 60_000) return current.accessToken;
    pending ??= refresh(client, refreshToken, endpoints).finally(() => {
      pending = undefined;
    });
    current = await pending;
    return current.accessToken;
  };
}
