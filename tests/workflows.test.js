import { afterAll, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Render the real workflow definitions without starting an agent or opening the user's database.
const dir = mkdtempSync(join(tmpdir(), "workflow-test-"));
const { createSmithers } = await import("smthrs");
let db = 0;
mock.module("smthrs", () => ({
  createSmithers: (schemas) => createSmithers(schemas, { dbPath: join(dir, String(db++) + ".db") }),
}));
mock.module("../agents", () => ({ agents: { smart: [], smartTool: [], cheapFast: [] } }));
afterAll(() => {
  mock.restore();
  rmSync(dir, { recursive: true, force: true });
});

const { default: meeting } = await import("../workflows/meeting-to-tickets.tsx");
const { default: fan } = await import("../workflows/fan-out-tabs.tsx");
const { default: compound } = await import("../workflows/compound-build.tsx");
const { default: skill } = await import("../workflows/skill-from-example.tsx");

function render(workflow, input, rounds = [{}]) {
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
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node?.props) return;
    const props = node.props;
    if (props.id) tasks[props.id] = props;
    if ("until" in props) tasks.loop = props;
    visit(props.children);
  }
  visit(tree);
  return tasks;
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
