import { expect, test } from "bun:test";

// WORKFLOW_BENCH=1 bun test tests/workflows.test.js -t "benchmark:"
// Measure schema parsing, graph construction and graph traversal together.
// Prepare fixture rows outside the timed section. No task executes.
export function registerBenchmarks({ render, meeting, fan, brain, compound, inbox }) {
  if (process.env.WORKFLOW_BENCH !== "1") return;

  function bench(label, plan, verify) {
    test("benchmark: " + label, () => {
      for (let i = 0; i < 10; i++) verify(plan());
      const times = [];
      for (let sample = 0; sample < 15; sample++) {
        const start = performance.now();
        let result;
        for (let i = 0; i < 10; i++) result = plan();
        times.push((performance.now() - start) / 10);
        verify(result);
      }
      times.sort((a, b) => a - b);
      console.log(label, "median ms/graph", times[7].toFixed(4), "over 15 batches of 10");
    });
  }

  const tasks = Array.from({ length: 100 }, (_, i) => "Review documentation for the common editor components " + i);
  const extract = { actionItems: tasks.map((title, i) => ({ title, owner: "Editor " + i, context: "Review notes" })) };
  const input = { prompt: "Update the design guide", mode: "prose" };
  const research = { summary: "Existing work", priorArt: tasks, openQuestions: tasks.slice(0, 20) };
  const failed = { validate: { allPassed: false, failingSummary: "Tests" }, review: { approved: false, feedback: "Docs" } };
  const delivery = {
    email: { from: "editor@example.test", subject: "Feedback", body: "Thoughts?" },
    triage: { category: "reply", reason: "Question" },
    draft: { subject: "Update", body: "Looks good" }, approval: { approved: true },
  };

  bench("fan-out with 100 colliding slugs",
    () => render(fan, { tasks, concurrency: 4 }),
    result => expect(Object.keys(result)).toHaveLength(100));
  bench("expand 100 meeting commitments",
    () => render(meeting, { transcript: "Meeting" }, [{ extract }]),
    result => expect(Object.keys(result)).toHaveLength(101));
  bench("prepare a plan from a large reading list",
    () => render(brain, input, [{ research }]),
    result => expect(result.plan.children).toContain(tasks.at(-1)));
  bench("rebuild a rejected compound iteration",
    () => render(compound, {}, [failed, {}]),
    result => expect(result.implement.children).toContain("REVIEW REJECTED"));
  bench("resume a reviewed inbox reply",
    () => render(inbox, {}, [delivery]),
    result => expect(result.send.children).toContain(delivery.draft.body));
}
