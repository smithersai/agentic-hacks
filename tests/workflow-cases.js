import { registerSessions } from "./workflow-sessions.js";
import { registerBenchmarks } from "./workflow-bench.js";
import { registerProperties } from "./workflow-properties.js";
import { describe, expect, test } from "bun:test";
import { renderWorkflow } from "smthrs/testing";

export function registerWorkflowCases({ render, graph, agents, inbox, errand, brain, recall, digest, meeting, fan, compound, skill }) {
  registerProperties({ graph, render, meeting, fan, inbox, errand, skill, brain });
  registerSessions({ render, inbox, errand, brain, compound, meeting, recall, skill });
  registerBenchmarks({ render, meeting, fan, brain, compound, inbox });
  const email = { from: "lee@example.test", subject: "Date?", body: "When is the review?\nThanks" };
  const reply = { email, triage: { category: "reply", reason: "question" } };
  const draft = { subject: "Review slot", body: "Tuesday.\nBest, Ada" };
  const yes = { approved: true };
  const no = { approved: false };
  const mail = (rows = {}, input = {}) => render(inbox, input, [rows]);
  const rejects = (schema, value) => expect(schema.safeParse(value).success).toBe(false);

  describe("inbox routing", () => {
    test("before delivery the only active node is the durable inbound event", () => {
      const tasks = mail();
      expect(Object.keys(tasks)).toEqual(["inbound"]);
      expect(tasks.inbound.event).toBe("inbound-email");
    });
    test("the default wait fails after a day rather than starting work", () => {
      expect(mail().inbound).toMatchObject({ timeoutMs: 86_400_000, onTimeout: "fail" });
    });
    test("an explicit integer deadline reaches the event node unchanged", () => {
      expect(mail({}, { timeoutMs: 3210 }).inbound.timeoutMs).toBe(3210);
      rejects(inbox.inputSchema, { timeoutMs: 0.5 });
    });
    test("an event missing its text cannot proceed to triage", () => {
      rejects(mail().inbound.output, { from: email.from, subject: email.subject });
    });
    test("delivery retains multiline mail and strips unrelated envelope fields", () => {
      expect(mail().inbound.output.parse({ ...email, envelope: "extra" })).toEqual(email);
    });
    test("triage sees the configured mailbox, original sender, subject and body", () => {
      const tasks = mail({ email }, { mailbox: "team@example.test" });
      expect(Object.keys(tasks)).toEqual(["inbound", "triage"]);
      for (const term of ["team@example.test", ...Object.values(email)]) expect(tasks.triage.children).toContain(term);
    });
    test("triage requires a supported route and an explanation", () => {
      const schema = mail({ email }).triage.output;
      rejects(schema, { category: "archive", reason: "none" });
      rejects(schema, { category: "reply" });
    });
    test("ignored mail activates neither response nor task handoff", () => {
      expect(Object.keys(mail({ email, triage: { category: "ignore" } }))).toEqual(["inbound", "triage"]);
    });
    test("work requests hand off the original message without requesting a reply", () => {
      const tasks = mail({ email, triage: { category: "task" } });
      expect(Object.keys(tasks)).toEqual(["inbound", "triage", "dispatch"]);
      expect(tasks.dispatch.children).toContain("compound-build");
      expect(tasks.dispatch.children).toContain(email.body);
    });
    test("a request made entirely in the subject reaches dispatch with its sender", () => {
      const request = { ...email, subject: "Restore the missing download link", body: "" };
      const { dispatch } = mail({ email: request, triage: { category: "task", reason: "Site fix" } });
      expect(dispatch.children).toContain(request.subject);
      expect(dispatch.children).toContain(request.from);
    });
    test("a saved task classification alone cannot dispatch a missing email", () => {
      expect(mail({ triage: { category: "task", reason: "Site fix" } }).dispatch).toBeUndefined();
    });
    test("dispatch records a one-line handoff separately from the triage decision", async () => {
      const triage = { category: "task", reason: "Site fix" };
      const { tasks } = await renderWorkflow(inbox, {
        input: inbox.inputSchema.parse({}),
        outputs: {
          email: [{ nodeId: "inbound", iteration: 0, ...email, subject: "Fix site", body: "Restore the download link" }],
          triage: [{ nodeId: "triage", iteration: 0, ...triage }],
        },
      });
      const dispatch = tasks.find((task) => task.nodeId === "dispatch");
      expect(dispatch.outputTableName).toBe("dispatch");
      const handoff = { title: "Restore the download link", workflow: "compound-build" };
      expect(dispatch.outputSchema.parse(handoff)).toEqual(handoff);
      rejects(dispatch.outputSchema, triage);
      rejects(dispatch.outputSchema, { ...handoff, title: " " });
      rejects(dispatch.outputSchema, { ...handoff, title: "Fix\nLink" });
      rejects(dispatch.outputSchema, { ...handoff, workflow: "inbox-agent" });
    });
    test("reply drafting keeps the original correspondence together", () => {
      const tasks = mail(reply);
      for (const term of Object.values(email)) expect(tasks.draft.children).toContain(term);
      expect(tasks.dispatch).toBeUndefined();
    });
    test("the approval preview distinguishes drafting from a finished response", () => {
      const { gate } = mail(reply);
      expect(gate.request).toEqual({ title: "Send reply to lee@example.test?", summary: "Drafting…" });
      expect(gate.onDeny).toBe("skip");
    });
    test("a draft must contain both the new subject and the response text", () => {
      rejects(mail(reply).draft.output, { body: draft.body });
      rejects(mail(reply).draft.output, { subject: draft.subject });
    });
    test("the gate previews the complete new subject and multiline body", () => {
      const tasks = mail({ ...reply, draft });
      expect(tasks.gate.request.summary).toBe("Subject: Review slot\n\nTuesday.\nBest, Ada");
      expect(tasks.send).toBeUndefined();
    });
    test("a denied draft remains visible without activating send", () => {
      expect(Object.keys(mail({ ...reply, draft, approval: no }))).toEqual(["inbound", "triage", "draft", "gate"]);
    });
    test("approval alone cannot create a send step without a draft", () => {
      expect(mail({ ...reply, approval: yes }).send).toBeUndefined();
    });
    test("an approved draft cannot send without the original email", () => {
      const tasks = mail({ triage: reply.triage, draft, approval: yes });
      expect(Object.keys(tasks)).toEqual(["inbound"]);
    });
    test("an approved reply addresses the sender with the reviewed draft", () => {
      const { send } = mail({ ...reply, draft, approval: yes });
      expect(send.children).toContain("To: lee@example.test\nSubject: Review slot\n\n" + draft.body);
      expect(send.children).not.toContain(email.body);
    });
    test("an unsuccessful send is representable but an unspecified result is not", () => {
      const schema = mail({ ...reply, draft, approval: yes }).send.output;
      expect(schema.parse({ sent: false })).toEqual({ sent: false });
      rejects(schema, {});
    });
    test("triage and writing use distinct configured agent roles", () => {
      const tasks = mail({ ...reply, draft, approval: yes });
      expect(tasks.triage.agent).toBe(agents.cheapFast);
      expect(tasks.draft.agent).toBe(agents.smart);
      expect(tasks.send.agent).toBe(agents.smart);
    });
  });

  const plan = { intent: "Reserve a room", command: "reviewed action", reversible: false, cost: "5 credits" };
  const run = (rows = {}, input = {}) => render(errand, input, [rows]);
  describe("errand review", () => {
    test("initial planning has an idle gate and no action node", () => {
      expect(Object.keys(run())).toEqual(["plan", "gate"]);
      expect(run().gate.request.summary).toBe("Planning…");
    });
    test("without a tool hint the planner sees only the requested errand", () => {
      const prompt = run({}, { errand: "Find a room" }).plan.children;
      expect(prompt).toContain("ERRAND: Find a room");
      expect(prompt).not.toContain("CLI HINT:");
    });
    test("an optional tool hint goes to planning but cannot replace the reviewed action", () => {
      const tasks = run({ plan, approval: yes }, { cli: "meeting helper" });
      expect(tasks.plan.children).toContain("CLI HINT: meeting helper");
      expect(tasks.execute.children).not.toContain("meeting helper");
    });
    test("the plan must state whether the action is reversible", () => {
      rejects(run().plan.output, { intent: plan.intent, command: plan.command });
    });
    test("missing estimated cost is shown explicitly as none", () => {
      const parsed = run().plan.output.parse({ ...plan, cost: undefined });
      expect(run({ plan: parsed }).gate.request.summary).toContain("Cost: none");
    });
    test("the gate includes the action, its intent, reversibility and estimated cost", () => {
      expect(run({ plan }).gate.request.summary).toBe("Intent: Reserve a room\nCommand: reviewed action\nReversible: false\nCost: 5 credits");
    });
    test("a reversible action still needs a decision", () => {
      expect(run({ plan: { ...plan, reversible: true } }).execute).toBeUndefined();
    });
    test("denial skips execution while preserving the review request", () => {
      const tasks = run({ plan, approval: no });
      expect(tasks.gate.onDeny).toBe("skip");
      expect(tasks.execute).toBeUndefined();
    });
    test("an approval without a recorded plan is insufficient", () => {
      expect(run({ approval: yes }).execute).toBeUndefined();
    });
    test("approval accepts a boolean decision rather than free text", () => {
      rejects(run().gate.output, { approved: "yes" });
      expect(run().gate.output.parse({ approved: false, note: "" })).toEqual(no);
    });
    test("the approved result permits an explicit non-run with no captured output", () => {
      const { execute } = run({ plan, approval: yes });
      expect(execute.children).toContain("\n\nreviewed action\n\n");
      expect(execute.output.parse({ ran: false })).toEqual({ ran: false, output: "" });
    });
  });
  describe("idea to plan", () => {
    const idea = { prompt: "A launch plan\nfor three regions" };
    const planning = (input = idea, research) => render(brain, input, [{ research }]);
    test("code plans default to the file consumed by compound builds", () => {
      const planPath = compound.inputSchema.parse({}).plan;
      expect(planning().plan.children).toContain('Write it to "' + planPath + '"');
    });
    test("dictation is carried verbatim through both planning stages", () => {
      const tasks = planning();
      for (const stage of [tasks.research, tasks.plan]) expect(stage.children).toContain('"""' + idea.prompt + '"""');
    });
    test("code mode pairs repository research with an explicit verification section", () => {
      expect(planning().research.children).toContain("current codebase");
      expect(planning().plan.children).toContain("Verification section");
    });
    test("prose mode pairs prior art with observable success criteria", () => {
      const tasks = planning({ ...idea, mode: "prose", out: "notes/launch.md" });
      expect(tasks.research.children).toContain("existing notes, docs, and the public web");
      expect(tasks.plan.children).toContain("Success Criteria section");
      expect(tasks.plan.children).toContain("notes/launch.md");
      expect(tasks.plan.children).not.toContain("Verification section");
    });
    test("unknown grounding modes are rejected before task creation", () => {
      rejects(brain.inputSchema, { mode: "slides" });
    });
    test("the pending plan does not claim research was completed", () => {
      expect(planning().plan.children).not.toContain("WHAT EXISTS");
    });
    test("research may omit both lists while still requiring a summary", () => {
      const schema = planning().research.output;
      expect(schema.parse({ summary: "Prior work" })).toEqual({ summary: "Prior work", priorArt: [], openQuestions: [] });
      rejects(schema, { priorArt: [] });
    });
    test("the plan preserves ordered references and separates open questions", () => {
      const prompt = planning(idea, { summary: "Existing work", priorArt: ["doc B", "doc A"], openQuestions: ["Who?", "When?"] }).plan.children;
      expect(prompt).toContain("WHAT EXISTS (from research):\nExisting work\n\nPrior art:\n- doc B\n- doc A");
      expect(prompt).toContain("Resolve these open questions in the plan:\n- Who?\n- When?");
    });
    test("plan results require an output location and normalize missing step lists", () => {
      const schema = planning().plan.output;
      rejects(schema, { summary: "Done" });
      expect(schema.parse({ summary: "Done", path: "out" }).steps).toEqual([]);
    });
    test("tool research precedes the planning agent", () => {
      const tasks = planning();
      expect(Object.keys(tasks)).toEqual(["research", "plan"]);
      expect(tasks.research.agent).toBe(agents.smartTool);
      expect(tasks.plan.agent).toBe(agents.smart);
    });
  });

  describe("knowledge recall", () => {
    const input = { question: "Keep REST?", vault: "Team notes/2026" };
    const decide = (notes) => render(recall, input, [{ recall: notes }]);
    test("the selected vault and question reach the search stage", () => {
      expect(decide().recall.children).toContain('vault at "Team notes/2026"');
      expect(decide().recall.children).toContain("QUESTION: Keep REST?");
    });
    test("the original question is the memory query with a bounded result count", () => {
      expect(decide().decision.memory.recall).toMatchObject({ query: input.question, topK: 8 });
      expect(decide().decision.children).toContain("QUESTION: Keep REST?");
    });
    test("the decision writes back to the same global namespace it recalls", () => {
      const { memory } = decide().decision;
      expect(memory.remember).toEqual({ key: "decisions", namespace: { kind: "global", id: "global" } });
      expect(memory.recall.namespace).toEqual(memory.remember.namespace);
    });
    test("a missing vault result is explicitly labeled", () => {
      expect(decide().decision.children).toContain("FROM THE VAULT:\n(none found)");
    });
    test("empty recall output has independent notes and decisions lists", () => {
      const output = decide().recall.output.parse({});
      expect(output).toEqual({ relevantNotes: [], priorDecisions: [] });
      expect(output.relevantNotes).not.toBe(output.priorDecisions);
    });
    test("prior decisions follow the notes in their own section", () => {
      const tasks = decide({ relevantNotes: ["docs", "design"], priorDecisions: ["REST", "JSON"] });
      expect(tasks.decision.children).toContain("Relevant notes:\n- docs\n- design\n\nPrior decisions:\n- REST\n- JSON");
    });
    test("a conclusion without a memory note cannot complete the decision", () => {
      rejects(decide().decision.output, { decision: "Keep", rationale: "Compatible" });
    });
    test("a memory note cannot substitute for the decision rationale", () => {
      rejects(decide().decision.output, { decision: "Keep", memoryNote: "REST retained" });
    });
    test("successive questions do not reuse the previous query or vault excerpt", () => {
      const first = decide({ relevantNotes: ["Old proposal"], priorDecisions: [] });
      const next = render(recall, { question: "Which region?" });
      expect(first.decision.memory.recall.query).toBe(input.question);
      expect(next.decision.memory.recall.query).toBe("Which region?");
      expect(next.decision.children).not.toContain("Old proposal");
    });
  });

  describe("daily digest", () => {
    test("scheduled runs need no explicit input and target the latest digest", () => {
      const { children } = render(digest, {}).digest;
      expect(children).toContain("research/digest-latest.md");
      expect(children).toContain("TOPICS:\n- ai agents");
    });
    test("topic order and repeated topic names survive rendering", () => {
      const tasks = render(digest, { topics: ["z", "中", "z"], out: "daily.md" });
      expect(tasks.digest.children).toContain("TOPICS:\n- z\n- 中\n- z");
      expect(tasks.digest.children).toContain('"daily.md"');
    });
    test("a single unstructured topic string is not a topic list", () => {
      rejects(digest.inputSchema, { topics: "release news" });
    });
    test("a digest result can carry only a path but cannot omit it", () => {
      const schema = render(digest, {}).digest.output;
      expect(schema.parse({ path: "day.md" })).toEqual({ path: "day.md", highlights: [] });
      rejects(schema, { highlights: ["one"] });
    });
    test("the researcher receives one combined assignment with time window and summary size", () => {
      const tasks = render(digest, { topics: ["first", "second"] });
      expect(Object.keys(tasks)).toEqual(["digest"]);
      expect(tasks.digest.agent).toBe(agents.smartTool);
      expect(tasks.digest.children).toContain("last ~30 days");
      expect(tasks.digest.children).toContain("5-bullet");
    });
  });
  describe("compound build prompts and outputs", () => {
    const build = (rounds, input = {}) => render(compound, input, rounds);
    const rejected = {
      validate: { allPassed: false, failingSummary: "missing file" },
      review: { approved: false, feedback: "missing docs" },
    };
    test("the initial attempt has no retry guidance and review shows pending validation", () => {
      const first = build();
      expect(first.implement.children).not.toContain("previous attempt");
      expect(first.review.children).toContain("(pending)");
    });
    test("the implementation receives failures and review concerns in distinct sections", () => {
      expect(build([rejected, {}]).implement.children)
        .toContain("VALIDATION FAILED:\nmissing file\n\nREVIEW REJECTED:\nmissing docs");
    });
    test("a successful validation summary is excluded from retry guidance", () => {
      const previous = { ...rejected, validate: { allPassed: true, failingSummary: "old failure" } };
      const prompt = build([previous, {}]).implement.children;
      expect(prompt).toContain("missing docs");
      expect(prompt).not.toContain("old failure");
    });
    test("approval feedback is excluded from the failure report", () => {
      const previous = { ...rejected, review: { approved: true, feedback: "positive note" } };
      expect(build([previous, {}]).implement.children).not.toContain("positive note");
    });
    test("retries ignore obsolete advice from older iterations", () => {
      const prompt = build([rejected, { review: { approved: false, feedback: "latest" } }, {}]).implement.children;
      expect(prompt).toContain("latest");
      expect(prompt).not.toContain("missing file");
      expect(prompt).not.toContain("missing docs");
    });
    test("the implementation prompt stays stable as current outputs arrive", () => {
      expect(build([rejected, {}]).implement.children).toBe(build([rejected, rejected]).implement.children);
    });
    test("the reviewer receives the current validation result rather than the previous failure", () => {
      const current = { allPassed: true, failingSummary: "" };
      const prompt = build([rejected, { validate: current }]).review.children;
      expect(prompt).toContain(JSON.stringify(current));
      expect(prompt).not.toContain("missing file");
    });
    test("learning does not attribute a prior implementation to the current iteration", () => {
      const previous = { implement: { summary: "old implementation", filesTouched: ["outdated"] } };
      expect(build([previous, {}]).learning.children).not.toContain("old implementation");
    });
    test("memory lookup includes both the plan path and validation label", () => {
      const tasks = build([{}], { plan: "A B.md", verify: "fixture checks" });
      expect(tasks.implement.memory.recall).toMatchObject({ topK: 5, query: "build-learnings A B.md fixture checks" });
      expect(tasks.learning.memory.remember.key).toBe("build-learnings");
    });
    test("a custom attempt limit and validation instruction reach their respective nodes", () => {
      const tasks = build([{}], { maxIterations: 7, verify: "fixture checks" });
      expect(tasks.loop.maxIterations).toBe(7);
      expect(tasks.validate.children).toContain("Run: fixture checks\n");
      rejects(compound.inputSchema, { maxIterations: 2.5 });
    });
    test("implementation summaries may omit the file list", () => {
      const schema = build().implement.output;
      expect(schema.parse({ summary: "no changes" }).filesTouched).toEqual([]);
      rejects(schema, { filesTouched: [] });
    });
    test("validation and review require separate boolean verdicts", () => {
      const tasks = build();
      rejects(tasks.validate.output, { approved: true });
      rejects(tasks.review.output, { allPassed: true });
      expect(tasks.validate.output.parse({ allPassed: true }).failingSummary).toBe("");
      expect(tasks.review.output.parse(yes).feedback).toBe("");
    });
    test("learning is a distinct final step with a required reusable note", () => {
      const tasks = build();
      expect(Object.keys(tasks)).toEqual(["loop", "implement", "validate", "review", "learning"]);
      expect(tasks.learning.agent).toBe(agents.cheapFast);
      rejects(tasks.learning.output, { summary: "Done" });
    });
  });

  describe("skill reproduction", () => {
    const input = { exemplar: "example/ship", goal: "weekly review", out: "output/weekly" };
    const study = { structure: "Title and checklist", conventions: ["Short", "Ordered"] };
    const copy = (...rounds) => render(skill, input, rounds.length ? rounds : [{}]);
    test("study precedes the repeated build and comparison stages", () => {
      const tasks = copy();
      expect(Object.keys(tasks)).toEqual(["study", "loop", "build", "check"]);
      expect(tasks.study.children).toContain(input.exemplar);
      expect(tasks.loop.maxIterations).toBe(3);
    });
    test("the first build labels unavailable exemplar analysis explicitly", () => {
      expect(copy().build.children).toContain("(study pending)");
    });
    test("study conventions reach the builder in the supplied order", () => {
      expect(copy({ study }).build.children).toContain("Title and checklist\nCONVENTIONS:\n- Short\n- Ordered");
    });
    test("the latest study result replaces an earlier convention list", () => {
      const prompt = copy({ study }, { study: { structure: "New pattern", conventions: [] } }).build.children;
      expect(prompt).toContain("New pattern");
      expect(prompt).not.toContain("Ordered");
    });
    test("a retry retains the original exemplar study while applying recent gaps", () => {
      const tasks = copy({ study }, { check: { conforms: false, gaps: "Needs footer" } }, {});
      expect(tasks.build.children).toContain(study.structure);
      expect(tasks.build.children).toContain("Needs footer");
      expect(tasks.loop.until).toBe(false);
    });
    test("a successful comparison clears prior gap guidance", () => {
      const tasks = copy({ check: { conforms: false, gaps: "obsolete" } }, { check: { conforms: true, gaps: "" } });
      expect(tasks.loop.until).toBe(true);
      expect(tasks.build.children).not.toContain("obsolete");
    });
    test("the comparison checks location, goal and exemplar together", () => {
      const tasks = copy();
      for (const term of Object.values(input)) expect(tasks.check.children).toContain(term);
      expect(tasks.check.agent).toBe(agents.cheapFast);
    });
    test("a custom iteration cap leaves the study outside the repeated work", () => {
      const tasks = render(skill, { maxIterations: 1 });
      expect(tasks.loop.maxIterations).toBe(1);
      expect(tasks.loop.children.props.children.map(node => node.props.id)).toEqual(["build", "check"]);
    });
    test("a structure alone is a valid study but an implementation also requires its path", () => {
      const tasks = copy();
      expect(tasks.study.output.parse({ structure: "outline" }).conventions).toEqual([]);
      rejects(tasks.build.output, { summary: "generated" });
    });
    test("a check requires a conformance verdict and defaults missing gap details", () => {
      const schema = copy().check.output;
      expect(schema.parse({ conforms: true }).gaps).toBe("");
      rejects(schema, { gaps: "missing" });
    });
  });
  describe("ticket expansion", () => {
    const input = { transcript: "Planning notes" };
    const tickets = (actionItems) => render(meeting, input, [{ extract: { actionItems } }]);
    const item = { title: "Ship Docs", owner: "Lee", context: "By Friday" };
    test("before extraction there are no ticket tasks", () => {
      expect(Object.keys(render(meeting, input))).toEqual(["extract"]);
    });
    test("a valid empty extraction does not invent follow-ups", () => {
      const result = render(meeting, input).extract.output.parse({});
      expect(result.actionItems).toEqual([]);
      expect(Object.keys(tickets(result.actionItems))).toEqual(["extract"]);
    });
    test("unknown transcript formats are rejected", () => {
      rejects(meeting.inputSchema, { ...input, format: "audio" });
    });
    test("file format quotes embedded punctuation without changing the path", () => {
      const transcript = 'Notes/"Q2".md';
      const prompt = render(meeting, { transcript, format: "path" }).extract.children;
      expect(prompt).toContain("file at " + JSON.stringify(transcript));
    });
    test("text mode trims only the outer whitespace of meeting notes", () => {
      const tasks = render(meeting, { transcript: "   Alice\n  Bob   ", format: "text" });
      expect(tasks.extract.children.endsWith("Alice\n  Bob")).toBe(true);
    });
    test("an untitled commitment fails extraction rather than spawning an incomplete task", () => {
      rejects(render(meeting, input).extract.output, { actionItems: [{ owner: "Lee" }] });
    });
    test("a title alone gets an unassigned owner and blank context", () => {
      const parsed = render(meeting, input).extract.output.parse({ actionItems: [{ title: "Review" }] });
      expect(parsed.actionItems).toEqual([{ title: "Review", owner: "unassigned", context: "" }]);
    });
    test("the first ticket uses a one-based filename under the default inbox", () => {
      expect(tickets([item])["ticket:0:ship-docs"].children).toContain('".smithers/tickets/inbox/1-ship-docs.md"');
    });
    test("an all-Unicode title uses the item fallback while keeping its display title", () => {
      const task = tickets([{ ...item, title: "整理" }])["ticket:0:"];
      expect(task.children).toContain("1-item.md");
      expect(task.children).toContain("Title: 整理");
    });
    test("parallel ticket prompts keep each owner and context with the associated title", () => {
      const next = { title: "Release", owner: "Rae", context: "After review" };
      const tasks = tickets([item, next]);
      expect(tasks["ticket:1:release"].children).toContain("Title: Release\nOwner: Rae\nContext from the meeting: After review");
      expect(tasks["ticket:0:ship-docs"].children).not.toContain(next.context);
    });
    test("the parallel cap does not truncate a larger extraction", () => {
      const actionItems = Array.from({ length: 8 }, (_, i) => ({ ...item, title: "Work " + i }));
      const { tasks, parallel } = graph(meeting, input, [{ extract: { actionItems } }]);
      expect(parallel[0].maxConcurrency).toBe(5);
      expect(Object.keys(tasks)).toHaveLength(9);
    });
    test("ticket writing changes the agent role from extraction to drafting", () => {
      const tasks = tickets([item]);
      expect(tasks.extract.agent).toBe(agents.smartTool);
      expect(tasks["ticket:0:ship-docs"].agent).toBe(agents.cheapFast);
    });
    test("a ticket result must identify the saved file and display title", () => {
      const schema = tickets([item])["ticket:0:ship-docs"].output;
      rejects(schema, { title: item.title });
      rejects(schema, { path: "ticket.md" });
    });
  });

  describe("independent tabs", () => {
    const input = { tasks: ["One", "Two"] };
    const tab = () => render(fan, input)["tab:0:one"];
    test("the default concurrency cap is five", () => {
      expect(graph(fan, input).parallel[0].maxConcurrency).toBe(5);
    });
    test("serial scheduling still renders every independent task", () => {
      const { parallel, tasks } = graph(fan, { ...input, concurrency: 1 });
      expect(parallel[0].maxConcurrency).toBe(1);
      expect(Object.keys(tasks)).toEqual(["tab:0:one", "tab:1:two"]);
    });
    test("fractional concurrency is invalid even when positive", () => {
      rejects(fan.inputSchema, { ...input, concurrency: 1.5 });
    });
    test("a single blank task invalidates an otherwise populated list", () => {
      rejects(fan.inputSchema, { tasks: ["One", " \n", "Two"] });
    });
    test("punctuation runs collapse only in the tab identifier", () => {
      const tasks = render(fan, { tasks: ["  +++Task: Q3 / Review!  "] });
      expect(tasks["tab:0:task-q3-review"].children).toContain("TASK: +++Task: Q3 / Review!");
    });
    test("a multiline task keeps the internal spacing of its instructions", () => {
      const tasks = render(fan, { tasks: ["First\n    Next"] });
      expect(tasks["tab:0:first-next"].children).toContain("TASK: First\n    Next");
    });
    test("sibling task descriptions are not mixed into the first prompt", () => {
      const tasks = render(fan, { tasks: ["Draft plan", "Prepare transport"] });
      expect(tasks["tab:0:draft-plan"].children).not.toContain("Prepare transport");
    });
    test("non-Latin descriptions remain individually addressable by position", () => {
      expect(Object.keys(render(fan, { tasks: ["準備", "整理"] }))).toEqual(["tab:0:", "tab:1:"]);
    });
    test("changing concurrency does not alter task identity or instructions", () => {
      const before = render(fan, input);
      const after = render(fan, { ...input, concurrency: 9 });
      expect(Object.keys(after)).toEqual(Object.keys(before));
      for (const id of Object.keys(before)) expect(after[id].children).toBe(before[id].children);
    });
    test("an unsuccessful task has a structured result with an explicit negative verdict", () => {
      const record = { task: "One", summary: "Pending", succeeded: false };
      expect(tab().output.parse(record)).toEqual(record);
      rejects(tab().output, { task: "One", summary: "Pending" });
    });
    test("task metadata from a provider survives structured result parsing", () => {
      const output = tab().output.parse({ task: "One", summary: "Done", succeeded: true, files: ["one.md"] });
      expect(output.files).toEqual(["one.md"]);
    });
  });
}
