import { afterAll, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Render the real workflow definitions without starting an agent or opening the user's database.
const dir = mkdtempSync(join(tmpdir(), "workflow-test-"));
const { createSmithers, WaitForEvent } = await import("smthrs");
let db = 0;
mock.module("smthrs", () => ({
  WaitForEvent,
  createSmithers: (schemas) => createSmithers(schemas, { dbPath: join(dir, String(db++) + ".db") }),
}));
const agents = { smart: [], smartTool: [], cheapFast: [] };
mock.module("../agents", () => ({ agents }));
afterAll(() => {
  mock.restore();
  rmSync(dir, { recursive: true, force: true });
});

const { default: meeting } = await import("../workflows/meeting-to-tickets.tsx");
const { default: fan } = await import("../workflows/fan-out-tabs.tsx");
const { default: compound } = await import("../workflows/compound-build.tsx");
const { default: skill } = await import("../workflows/skill-from-example.tsx");

const { default: inbox } = await import("../workflows/inbox-agent.tsx");
const { default: errand } = await import("../workflows/errand-runner.tsx");
const { default: brain } = await import("../workflows/brain-dump-to-plan.tsx");
const { default: digest } = await import("../workflows/morning-research-digest.tsx");
const { default: recall } = await import("../workflows/knowledge-recall.tsx");

function graph(workflow, input, rounds = [{}]) {
  const iteration = rounds.length - 1;
  const tree = workflow.build({
    input: workflow.inputSchema.parse(input),
    iteration,
    // The driver may fall back to an earlier unscoped row for implicit iterations.
    outputMaybe: (key, options) => options.iteration === undefined
      ? rounds.map((round) => round[key]).findLast(Boolean)
      : rounds[options.iteration]?.[key],
    latest: (key) => rounds.map((round) => round[key]).findLast(Boolean),
  });
  const tasks = {};
  const parallel = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node?.props) return;
    const props = node.props;
    if (props.id) tasks[props.id] = props;
    if ("until" in props) tasks.loop = props;
    if ("maxConcurrency" in props) parallel.push(props);
    // Only collect work on the branch selected by the workflow.
    if ("if" in props) visit(props.if ? props.then : props.else);
    visit(props.children);
  }
  visit(tree);
  return { tasks, parallel };
}

function render(...args) {
  return graph(...args).tasks;
}

test("empty transcripts and empty task lists fail at the input boundary", () => {
  for (const input of [{}, { transcript: " \n" }]) expect(meeting.inputSchema.safeParse(input).success).toBe(false);
  for (const input of [{}, { tasks: [] }, { tasks: ["  "] }, { tasks: ["ok"], concurrency: 0 }]) {
    expect(fan.inputSchema.safeParse(input).success).toBe(false);
  }
});

test("fan-out keeps repeated tasks and identical truncated slugs distinct and in order", () => {
  const prefix = "a".repeat(40);
  const tasks = [`${prefix} first`, `${prefix} second`, `  ${prefix} first  `];
  const rendered = render(fan, { tasks, concurrency: 2 });
  expect(Object.keys(rendered)).toEqual(tasks.map((_, i) => `tab:${i}:${prefix}`));
  for (const [i, task] of tasks.entries()) {
    expect(rendered[`tab:${i}:${prefix}`].children).toContain(`TASK: ${task.trim()}\n`);
  }
});

test("pasted text stays inline and transcript paths remain usable", () => {
  for (const transcript of ["Alice: I will ship on Friday.", "Alice: Yes.\nBob: I'll follow up."]) {
    const prompt = render(meeting, { transcript }).extract.children;
    expect(prompt).toContain(transcript);
    expect(prompt).not.toContain('at "' + transcript + '"');
  }
  const transcript = "notes/team sync.md";
  expect(render(meeting, { transcript }).extract.children).toContain(transcript);
  expect(render(meeting, { transcript, format: "text" }).extract.children).toContain("pasted transcript verbatim");
  expect(render(meeting, { transcript, format: "path" }).extract.children).toContain('file at "notes/team sync.md"');
});

test("parallel tickets have distinct nonempty filenames for colliding titles", () => {
  const titles = ["Follow up", "Follow up", "a".repeat(50) + "1", "a".repeat(50) + "2", "確認", "修正"];
  const actionItems = titles.map((title) => ({ title, owner: "Alice", context: "" }));
  const tasks = render(meeting, { transcript: "notes.md", ticketDir: "out" }, [{ extract: { actionItems } }]);
  const paths = Object.values(tasks).filter((t) => t.id.startsWith("ticket:"))
    .map((t) => t.children.match(/"out\/([^"]+\.md)"/)?.[1]);
  expect(paths.every(Boolean)).toBe(true);
  expect(new Set(paths).size).toBe(titles.length);
});

const failed = {
  validate: { allPassed: false, failingSummary: "types failed" },
  review: { approved: true, feedback: "fine" },
};

test("retry uses prior feedback but approval must come from the same iteration", () => {
  const tasks = render(compound, {}, [failed, { validate: { allPassed: true } }]);
  expect(tasks.implement.children).toContain("types failed");
  expect(tasks.loop.until).toBe(false);
  expect(tasks.loop.onMaxReached).toBe("fail");
  const retry = render(skill, {}, [{ check: { conforms: false, gaps: "missing title" } }, {}]);
  expect(retry.build.children).toContain("missing title");
  expect(retry.loop.onMaxReached).toBe("fail");
  for (const workflow of [compound, skill]) {
    expect(workflow.inputSchema.safeParse({ maxIterations: 0 }).success).toBe(false);
  }
});

test("implementation recalls the same memory that gets the approved result", () => {
  const tasks = render(compound, { plan: "foo.md", verify: "bun test" }, [{
    implement: { summary: "fixed sorting", filesTouched: ["sort.ts"] },
    validate: { allPassed: true }, review: { approved: true, feedback: "LGTM" },
  }]);
  expect(tasks.loop.until).toBe(true);
  expect(tasks.implement.memory?.recall?.namespace).toEqual(tasks.learning.memory.remember.namespace);
  for (const term of ["foo.md", "bun test", "fixed sorting", "sort.ts", "LGTM"]) {
    expect(tasks.learning.children).toContain(term);
  }
});

test("documented commands supply tasks and reference existing workflow files", () => {
  const root = new URL("../", import.meta.url);
  const read = (path) => readFileSync(new URL(path, root), "utf8");
  const line = read("README.md").split("\n").find((s) => s.startsWith("smithers up workflows/fan-out-tabs"));
  const input = line.match(/--input '([^']+)'/)?.[1];
  expect(input).toBeDefined();
  expect(Object.keys(render(fan, JSON.parse(input))).length).toBeGreaterThan(0);
  const cron = read("workflows/morning-research-digest.tsx").match(/cron add "[^"]+" (\S+)/);
  expect(existsSync(new URL(cron[1], root))).toBe(true);
});

// All cases share this file's one mock scope and isolated Smithers databases.
const fixtures = { agents, graph, render, meeting, fan, compound, skill, inbox, errand, brain, digest, recall };
const { registerWorkflowCases } = await import("./workflow-cases.js");
registerWorkflowCases(fixtures);

// Exhaust the three-round state space. Each validation and review is either
// absent, rejected or accepted. Include interrupted and partially saved rounds.
function* buildHistories() {
  const outcomes = [undefined, false, true];
  const rounds = (i) => outcomes.flatMap((valid) => outcomes.map((approved) => ({
    validate: valid === undefined ? undefined : { allPassed: valid, failingSummary: "check-" + i },
    review: approved === undefined ? undefined : { approved, feedback: "review-" + i },
  })));
  for (const first of rounds(0)) {
    for (const second of rounds(1)) {
      for (const last of rounds(2)) yield [first, second, last];
    }
  }
}

test("only the current pair of positive decisions can complete the build", () => {
  let states = 0;
  let accepted = 0;
  for (const history of buildHistories()) {
    const last = history[2];
    const { loop } = render(compound, { maxIterations: 3 }, history);
    const votes = [last.review?.approved, last.validate?.allPassed].filter(Boolean).length;
    expect(loop.until).toBe(votes === 2);
    expect(loop.onMaxReached).toBe("fail");
    expect(loop.maxIterations).toBe(3);
    states++;
    if (loop.until) accepted++;
  }
  expect([states, accepted]).toEqual([729, 81]);
});

test("retry instructions contain exactly the preceding round's negative decisions", () => {
  for (const history of buildHistories()) {
    const { implement } = render(compound, { maxIterations: 3 }, history);
    const markers = implement.children.match(/(?:check|review)-[012]/g) ?? [];
    const expected = [];
    if (history[1].validate?.allPassed === false) expected.push("check-1");
    if (history[1].review?.approved === false) expected.push("review-1");
    expect(markers).toEqual(expected);
  }
});

test("the review and learning tasks never carry stale results through a missing output", () => {
  for (const history of buildHistories()) {
    const { review, learning } = render(compound, { maxIterations: 3 }, history);
    const { validate, review: decision } = history[2];
    expect(review.children.endsWith(validate ? JSON.stringify(validate) : "(pending)")).toBe(true);
    expect(learning.children.split("\n").slice(-2)).toEqual([
      "Validation: " + JSON.stringify(validate),
      "Review: " + JSON.stringify(decision),
    ]);
  }
});
