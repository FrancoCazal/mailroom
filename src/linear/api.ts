import { createHash } from "node:crypto";

/**
 * The Linear calls mailroom makes: find the team, create an issue, read an
 * issue back. GraphQL over fetch, with a personal API key.
 *
 * Creating is idempotent. Linear lets the client choose an issue's ID, so
 * mailroom derives it from the proposal's idempotency key: a retry after a
 * timeout sends the same ID, and if the first attempt did create the issue,
 * mailroom finds it instead of creating a second one.
 */

export const LINEAR_API = "https://api.linear.app/graphql";

export interface Issue {
  id: string;
  identifier: string;
  url: string;
}

export interface NewIssue {
  teamId: string;
  title: string;
  description: string;
  priority: number;
  dueDate: string | null;
}

export class LinearError extends Error {}

/** A UUID v4 in form, from any string: the same key always gives the same ID. */
export function uuidFromKey(key: string): string {
  const bytes = createHash("sha256").update(`mailroom:${key}`).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface Linear {
  team(key: string): Promise<{ id: string; key: string; name: string } | undefined>;
  issue(id: string): Promise<Issue | undefined>;
  /** Creates the issue with this ID, or returns the one an earlier attempt created. */
  createIssue(id: string, issue: NewIssue): Promise<Issue>;
}

export function linearClient(apiKey: string, url = LINEAR_API): Linear {
  async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await fetch(url, {
      method: "POST",
      // A personal API key goes in as it is; an OAuth token would be "Bearer …".
      headers: { authorization: apiKey, "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await response.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] };
    if (!response.ok || json.errors?.length) {
      const detail = json.errors?.map((error) => error.message).join("; ") ?? response.statusText;
      throw new LinearError(`Linear answered ${response.status}: ${detail}`);
    }
    return json.data as T;
  }

  const linear: Linear = {
    async team(key) {
      const data = await graphql<{ teams: { nodes: { id: string; key: string; name: string }[] } }>(
        "query Team($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key name } } }",
        { key },
      );
      return data.teams.nodes[0];
    },

    async issue(id) {
      try {
        const data = await graphql<{ issue: Issue | null }>("query Issue($id: String!) { issue(id: $id) { id identifier url } }", { id });
        return data.issue ?? undefined;
      } catch (error) {
        if (error instanceof LinearError && /not found|entity not found/i.test(error.message)) return undefined;
        throw error;
      }
    },

    async createIssue(id, issue) {
      try {
        const data = await graphql<{ issueCreate: { success: boolean; issue: Issue | null } }>(
          `mutation Create($input: IssueCreateInput!) {
             issueCreate(input: $input) { success issue { id identifier url } }
           }`,
          {
            input: {
              id,
              teamId: issue.teamId,
              title: issue.title,
              description: issue.description,
              priority: issue.priority,
              ...(issue.dueDate ? { dueDate: issue.dueDate } : {}),
            },
          },
        );
        if (data.issueCreate.success && data.issueCreate.issue) return data.issueCreate.issue;
        throw new LinearError("Linear did not create the issue.");
      } catch (error) {
        // An earlier attempt may have created it and lost the answer: then the
        // ID is taken, and the issue with it is the one this attempt wanted.
        const existing = await linear.issue(id).catch(() => undefined);
        if (existing) return existing;
        throw error;
      }
    },
  };
  return linear;
}
