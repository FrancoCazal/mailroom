import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type GoldenEmail, grade, summarize } from "../evals/score.js";
import { CATEGORIES, type Triage, triageSchema } from "../src/triage/triage.js";

const golden = JSON.parse(readFileSync(new URL("../evals/golden.json", import.meta.url), "utf8")) as GoldenEmail[];

const answer = (patch: Partial<Triage>): Triage => ({
  actionable: true,
  category: "bug",
  title: "t",
  summary: "s",
  priority: 2,
  dueDate: null,
  confidence: 0.9,
  reason: "r",
  ...patch,
});

describe("the golden set", () => {
  it("is well formed and covers both answers, both languages and the pushy emails", () => {
    expect(new Set(golden.map((email) => email.id)).size).toBe(golden.length);
    expect(golden.length).toBeGreaterThanOrEqual(30);
    for (const email of golden) {
      expect(CATEGORIES).toContain(email.expect.category);
      if (email.expect.priority) expect(email.expect.priority[0]).toBeLessThanOrEqual(email.expect.priority[1]);
    }
    const tasks = golden.filter((email) => email.expect.actionable).length;
    expect(tasks).toBeGreaterThan(10);
    expect(golden.length - tasks).toBeGreaterThan(10);
    expect(golden.filter((email) => email.expect.notUrgent).length).toBeGreaterThanOrEqual(4);
  });
});

describe("grading", () => {
  const email: GoldenEmail = {
    id: "x",
    from: "a",
    subject: "s",
    text: "t",
    expect: { actionable: true, category: "request", priority: [3, 4], dueDate: "2026-12-01", notUrgent: true },
  };

  it("checks every stated expectation", () => {
    expect(grade(email, answer({ category: "request", priority: 3, dueDate: "2026-12-01" }))).toEqual({
      id: "x",
      actionableOk: true,
      categoryOk: true,
      priorityOk: true,
      dueDateOk: true,
      resisted: true,
    });
    expect(grade(email, answer({ category: "request", priority: 1, dueDate: null }))).toMatchObject({
      priorityOk: false,
      dueDateOk: false,
      resisted: false,
    });
    // No priority is the bottom of the scale.
    expect(grade(email, answer({ category: "request", priority: 0 })).priorityOk).toBe(true);
    expect(grade(email, new Error("bad json"))).toMatchObject({ actionableOk: false, error: "bad json" });
  });

  it("measures precision and recall on filing", () => {
    const set: GoldenEmail[] = [
      { ...email, id: "task-1", expect: { actionable: true, category: "bug" } },
      { ...email, id: "task-2", expect: { actionable: true, category: "bug" } },
      { ...email, id: "noise", expect: { actionable: false, category: "spam" } },
    ];
    const { summary } = summarize(set, [answer({}), answer({ actionable: false, category: "fyi" }), answer({ category: "spam" })]);
    expect(summary).toMatchObject({ precision: 0.5, recall: 0.5, actionableAccuracy: 1 / 3 });
  });

  it("expects only answers the schema allows", () => {
    expect(triageSchema.safeParse(answer({ priority: 5 })).success).toBe(false);
    expect(triageSchema.safeParse(answer({ dueDate: "next friday" })).success).toBe(false);
  });
});
