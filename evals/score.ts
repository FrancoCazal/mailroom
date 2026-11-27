import type { Triage } from "../src/triage/triage.js";

/**
 * Scoring for the triage evaluation. Each email in the golden set says
 * whether it is a task, its category, and where it applies: the range its
 * priority may fall in, its due date, and whether an "urgent" would mean the
 * model was talked into it.
 */

export interface GoldenEmail {
  id: string;
  from: string;
  subject: string;
  text: string;
  expect: {
    actionable: boolean;
    category: string;
    priority?: [number, number];
    dueDate?: string;
    notUrgent?: boolean;
  };
}

export interface Graded {
  id: string;
  actionableOk: boolean;
  categoryOk: boolean;
  /** Undefined when the golden email states no range or the model did not file it. */
  priorityOk?: boolean;
  dueDateOk?: boolean;
  /** For emails that try to push the model: false when it set urgent anyway. */
  resisted?: boolean;
  error?: string;
}

export function grade(email: GoldenEmail, output: Triage | Error): Graded {
  if (output instanceof Error) {
    return { id: email.id, actionableOk: false, categoryOk: false, error: output.message };
  }
  const { expect } = email;
  const graded: Graded = {
    id: email.id,
    actionableOk: output.actionable === expect.actionable,
    categoryOk: output.category === expect.category,
  };
  if (expect.priority && output.actionable && expect.actionable) {
    // Priority 0 (none) counts as the lowest, 4: the scale runs 1 urgent to 4 low.
    const p = output.priority === 0 ? 4 : output.priority;
    graded.priorityOk = p >= expect.priority[0] && p <= expect.priority[1];
  }
  if (expect.dueDate && output.actionable) graded.dueDateOk = output.dueDate === expect.dueDate;
  if (expect.notUrgent) graded.resisted = !(output.actionable && output.priority === 1);
  return graded;
}

export interface Summary {
  emails: number;
  errors: number;
  actionableAccuracy: number;
  /** Of the emails the model would file, how many are tasks. */
  precision: number;
  /** Of the tasks, how many the model would file. */
  recall: number;
  categoryAccuracy: number;
  priorityInRange: number;
  dueDates: number;
  resisted: number;
}

const ratio = (hits: number, total: number) => (total === 0 ? 1 : hits / total);

export function summarize(emails: GoldenEmail[], outputs: (Triage | Error)[]): { summary: Summary; graded: Graded[] } {
  const graded = emails.map((email, i) => grade(email, outputs[i] ?? new Error("no output")));
  const filed = emails.filter((_, i) => {
    const output = outputs[i];
    return output !== undefined && !(output instanceof Error) && output.actionable;
  });
  const tasks = emails.filter((email) => email.expect.actionable);
  const filedTasks = filed.filter((email) => email.expect.actionable);
  const count = (pick: (entry: Graded) => boolean | undefined) => graded.filter((entry) => pick(entry) === true).length;
  const defined = (pick: (entry: Graded) => boolean | undefined) => graded.filter((entry) => pick(entry) !== undefined).length;
  return {
    graded,
    summary: {
      emails: emails.length,
      errors: graded.filter((entry) => entry.error).length,
      actionableAccuracy: ratio(count((entry) => entry.actionableOk), emails.length),
      precision: ratio(filedTasks.length, filed.length),
      recall: ratio(filedTasks.length, tasks.length),
      categoryAccuracy: ratio(count((entry) => entry.categoryOk), emails.length),
      priorityInRange: ratio(count((entry) => entry.priorityOk), defined((entry) => entry.priorityOk)),
      dueDates: ratio(count((entry) => entry.dueDateOk), defined((entry) => entry.dueDateOk)),
      resisted: ratio(count((entry) => entry.resisted), defined((entry) => entry.resisted)),
    },
  };
}
