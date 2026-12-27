import { expect, test } from "bun:test";

// Drive durable output rows through the workflow's own schemas. No task
// handlers, integration clients or agent tools are called by this harness.
export function registerSessions({ render, inbox, errand, brain, compound, meeting, recall, skill }) {
  test("a delivered message moves through triage, drafting, review and a recorded send result", () => {
    const state = {};
    const view = () => render(inbox, { mailbox: "team@example.test" }, [state]);
    state.email = view().inbound.output.parse({ from: "dev@example.test", subject: "Help", body: "Where are the docs?" });
    expect(view().triage.children).toContain(state.email.body);
    state.triage = view().triage.output.parse({ category: "reply", reason: "Asked about docs" });
    expect(view().draft.children).toContain(state.email.from);
    state.draft = view().draft.output.parse({ subject: "Documentation", body: "See the handbook." });
    expect(view().gate.request.summary).toContain(state.draft.body);
    expect(view().send).toBeUndefined();
    state.approval = view().gate.output.parse({ approved: true });
    expect(view().send.children).toContain("Subject: " + state.draft.subject);
    expect(view().send.output.parse({ sent: true })).toEqual({ sent: true });
  });

  test("a denied errand can be replanned without retaining the abandoned proposal", () => {
    const state = {};
    const view = () => render(errand, { errand: "Plan a meetup" }, [state]);
    state.plan = view().plan.output.parse({ intent: "Book", command: "fixture A", reversible: false, cost: "10" });
    state.approval = view().gate.output.parse({ approved: false });
    expect(view().execute).toBeUndefined();
    state.plan = view().plan.output.parse({ intent: "Reserve", command: "fixture B", reversible: true });
    expect(view().gate.request.summary).toContain("Cost: none");
    expect(view().execute).toBeUndefined();
    state.approval = view().gate.output.parse({ approved: true });
    const { execute } = view();
    expect(execute.children).toContain("fixture B");
    expect(execute.children).not.toContain("fixture A");
    expect(execute.output.parse({ ran: true }).output).toBe("");
  });

  test("research produces a plan path that a reviewed build can reuse in memory", () => {
    const input = { prompt: "Improve navigation", out: "design/navigation.md" };
    const research = render(brain, input).research.output.parse({ summary: "Sidebar exists", openQuestions: ["Which links?"] });
    const { plan } = render(brain, input, [{ research }]);
    expect(plan.children).toContain(research.openQuestions[0]);
    const written = plan.output.parse({ path: input.out, summary: "Navigation", steps: ["Group links"] });
    const state = {};
    const view = () => render(compound, { plan: written.path, verify: "fixture" }, [state]);
    expect(view().implement.children).toContain(written.path);
    state.implement = view().implement.output.parse({ summary: written.steps[0], filesTouched: ["sidebar.ts"] });
    state.validate = view().validate.output.parse({ allPassed: true });
    expect(view().review.children).toContain(JSON.stringify(state.validate));
    state.review = view().review.output.parse({ approved: true, feedback: "Consistent" });
    const { loop, learning } = view();
    expect(loop.until).toBe(true);
    for (const value of [written.path, written.steps[0], "sidebar.ts", state.review.feedback]) {
      expect(learning.children).toContain(value);
    }
    expect(learning.output.parse({ note: "Group related links" }).note).toBe("Group related links");
  });

  test("extracted follow-ups become separate validated ticket records", () => {
    const input = { transcript: "Lee and Kim will each review.", ticketDir: "review" };
    const extract = render(meeting, input).extract.output.parse({
      actionItems: [{ title: "Review", owner: "Lee" }, { title: "Review", owner: "Kim" }],
    });
    const tasks = render(meeting, input, [{ extract }]);
    const records = extract.actionItems.map(({ title, owner }, index) => {
      const task = tasks["ticket:" + index + ":review"];
      expect(task.children).toContain("Owner: " + owner);
      const path = task.children.match(/"(review\/[^"]+\.md)"/)?.[1];
      return task.output.parse({ title, path });
    });
    expect(records.map(row => row.path)).toEqual(["review/1-review.md", "review/2-review.md"]);
  });

  test("a vault decision becomes explicit prior context on a later question", () => {
    const first = render(recall, { question: "What format?" });
    const decision = first.decision.output.parse({ decision: "Markdown", rationale: "Portable", memoryNote: "Use Markdown" });
    const input = { question: "How should we document releases?" };
    const notes = render(recall, input).recall.output.parse({ priorDecisions: [decision.memoryNote] });
    const next = render(recall, input, [{ recall: notes }]);
    expect(next.decision.children).toContain("Prior decisions:\n- Use Markdown");
    expect(next.decision.memory.recall.query).toBe(input.question);
    expect(next.decision.memory.recall.namespace).toEqual(first.decision.memory.remember.namespace);
  });

  test("a nonconforming example goes through correction and a fresh comparison", () => {
    const input = { exemplar: "skills/notes", out: "skills/summary", goal: "Summarize" };
    const rounds = [{}];
    const view = () => render(skill, input, rounds);
    rounds[0].study = view().study.output.parse({ structure: "Heading and body", conventions: ["Dates"] });
    expect(view().build.children).toContain("Dates");
    rounds[0].build = view().build.output.parse({ path: input.out, summary: "Draft" });
    expect(view().check.children).toContain(rounds[0].build.path);
    rounds[0].check = view().check.output.parse({ conforms: false, gaps: "Add a date" });
    rounds.push({});
    expect(view().build.children).toContain(rounds[0].check.gaps);
    rounds[1].build = view().build.output.parse({ path: input.out, summary: "Dated summary" });
    rounds[1].check = view().check.output.parse({ conforms: true });
    expect(view().loop.until).toBe(true);
    expect(view().build.children).not.toContain("Add a date");
  });
}
