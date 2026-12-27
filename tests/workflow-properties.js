import { expect, test } from "bun:test";

const seed = Number(process.env.FUZZ_SEED ?? 8135);
const runs = Number(process.env.FUZZ_RUNS ?? 64);

function generate(check) {
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(runs) || runs < 1) {
    throw new Error("Use an integer FUZZ_SEED and positive integer FUZZ_RUNS");
  }
  let state = seed >>> 0;
  const int = (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 4294967296 * limit);
  };
  for (let i = 0; i < runs; i++) {
    try {
      check(int);
    } catch (cause) {
      throw new Error(`FUZZ_SEED=${seed} run=${i}`, { cause });
    }
  }
}

function titles(int) {
  const prefix = "Meeting".repeat(int(11));
  const fragments = ["Work", "FOO", "文", " ", "-", "é", "_", "2", "🌿"];
  return Array.from({ length: 1 + int(12) }, () => {
    const part = Array.from({ length: 1 + int(9) }, () => fragments[int(fragments.length)]).join("");
    return (prefix + part).trim() || "Item";
  });
}

export function registerProperties({ graph, render, meeting, fan, inbox, errand, skill, brain }) {
  test("generated task batches preserve every position and stay within the tab slug limit", () => {
    generate((int) => {
      const tasks = titles(int);
      const concurrency = 1 + int(9);
      const result = graph(fan, { tasks, concurrency });
      expect(result.parallel[0].maxConcurrency).toBe(concurrency);
      const rows = Object.values(result.tasks);
      expect(rows).toHaveLength(tasks.length);
      rows.forEach((row, index) => {
        const [type, position, slug] = row.id.split(":");
        expect([type, Number(position)]).toEqual(["tab", index]);
        expect(slug).toMatch(/^[a-z0-9-]{0,40}$/);
        expect(row.children).toContain("TASK: " + tasks[index] + "\n");
      });
    });
  });

  test("generated meeting outputs keep owners paired with numbered filenames", () => {
    generate((int) => {
      const raw = titles(int).map((title, i) => ({ title, owner: "owner-" + i }));
      const input = { transcript: "Planning", ticketDir: "tickets" };
      const extract = render(meeting, input).extract.output.parse({ actionItems: raw });
      const { tasks } = graph(meeting, input, [{ extract }]);
      const rows = Object.values(tasks).filter((t) => t.id.startsWith("ticket:"));
      expect(rows).toHaveLength(raw.length);
      rows.forEach((task, i) => {
        const file = task.children.match(/"tickets\/([^"]+\.md)"/)?.[1];
        expect(file).toMatch(new RegExp("^" + (i + 1) + "-[a-z0-9-]{1,50}\\.md$"));
        expect(task.children).toContain("Title: " + raw[i].title + "\nOwner: " + raw[i].owner + "\n");
      });
    });
  });

  test("inbox routes stay exclusive across changes to drafts and decisions", () => {
    generate((int) => {
      const email = { from: "lee@example.test", subject: "Question " + int(20), body: "Hello" };
      const category = ["reply", "task", "ignore"][int(3)];
      const draft = int(2) ? { subject: "Response", body: "Draft " + int(20) } : undefined;
      const approval = [undefined, { approved: false }, { approved: true }][int(3)];
      const tasks = render(inbox, {}, [{ email, triage: { category, reason: "fixture" }, approval, draft }]);
      expect(Boolean(tasks.dispatch)).toBe(category === "task");
      expect(Boolean(tasks.gate)).toBe(category === "reply");
      expect(Boolean(tasks.send)).toBe(category === "reply" && !!draft && approval?.approved === true);
    });
  });

  test("approved errand text is exactly the proposal reviewed at the gate", () => {
    generate((int) => {
      const plan = { intent: "Review", command: "fixture " + titles(int).join(" / "), reversible: !!int(2), cost: String(int(50)) };
      const before = render(errand, {}, [{ plan }]);
      const approval = before.gate.output.parse({ approved: true });
      const after = render(errand, {}, [{ plan, approval }]);
      expect(before.gate.request).toEqual(after.gate.request);
      expect(before.gate.request.summary.split("\n")[1]).toBe("Command: " + plan.command);
      expect(after.execute.children.split("\n\n")[1]).toBe(plan.command);
    });
  });

  test("interrupted skill iterations draw feedback only from the latest completed check", () => {
    generate((int) => {
      const history = Array.from({ length: 1 + int(8) }, (_, i) =>
        int(3) ? { check: { conforms: !!int(2), gaps: "gap-" + i } } : {});
      const last = [...history].reverse().find((row) => row.check)?.check;
      const tasks = render(skill, { maxIterations: 9 }, history);
      expect(tasks.loop.until).toBe(last?.conforms === true);
      expect(tasks.build.children.match(/gap-\d+/g) ?? []).toEqual(last && !last.conforms ? [last.gaps] : []);
    });
  });

  test("grounding mode changes the planning instructions without altering the dictated idea", () => {
    generate((int) => {
      const prompt = titles(int).join("\n");
      const out = "notes/idea-" + int(100) + ".md";
      const code = render(brain, { mode: "code", prompt, out });
      const prose = render(brain, { mode: "prose", prompt, out });
      for (const tasks of [code, prose]) {
        expect(tasks.research.children).toContain(prompt);
        expect(tasks.plan.children).toContain(prompt);
        expect(tasks.plan.children).toContain(out);
      }
      expect(code.research.children).not.toBe(prose.research.children);
      expect(code.plan.children).not.toBe(prose.plan.children);
    });
  });
}
