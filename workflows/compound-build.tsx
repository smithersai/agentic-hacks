// smithers-source: authored
// smithers-display-name: Compound Build (trust the plan)
/** @jsxImportSource smthrs */
//
// HACK: "Trust the plan — don't read it, just /ce-work it." Compound engineering:
//        the agent builds, *something checks the build*, and on failure it loops
//        with the feedback. "Trust the plan" is only safe because the loop has a
//        gate — it can't declare victory until the work is validated AND reviewed.
//
// Pair it with brain-dump-to-plan: that writes plan.md, this executes it.
//
//   smithers up workflows/compound-build.tsx --input '{"plan":"plan.md"}'
//   smithers up workflows/compound-build.tsx -d            # background; check `smithers ps`

import { createSmithers } from "smthrs";
import { z } from "zod/v4";
import { agents } from "../agents";

const inputSchema = z.object({
  /** Path to the plan written by brain-dump-to-plan (or any plan.md). */
  plan: z.string().default("plan.md"),
  /** Verification command the implementation must make pass. */
  verify: z.string().default("pnpm typecheck && bun test"),
  maxIterations: z.number().int().positive().default(4),
});

const implementSchema = z.looseObject({
  summary: z.string(),
  filesTouched: z.array(z.string()).default([]),
});

const validateSchema = z.looseObject({
  allPassed: z.boolean(),
  failingSummary: z.string().default(""),
});

const reviewSchema = z.looseObject({
  approved: z.boolean(),
  feedback: z.string().default(""),
});

const learningSchema = z.looseObject({ note: z.string() });

const { Workflow, Task, Sequence, Loop, smithers } = createSmithers({
  input: inputSchema,
  implement: implementSchema,
  validate: validateSchema,
  review: reviewSchema,
  learning: learningSchema,
});

export default smithers((ctx) => {
  const { plan, verify, maxIterations } = ctx.input;

  const validate = ctx.outputMaybe("validate", { nodeId: "validate", iteration: ctx.iteration });
  const review = ctx.outputMaybe("review", { nodeId: "review", iteration: ctx.iteration });
  const done = validate?.allPassed === true && review?.approved === true;

  // Keep the retry prompt stable while this iteration runs. Never pair a
  // previous approval with the current validation result.
  const previous = ctx.iteration - 1;
  const failure = previous >= 0 ? ctx.outputMaybe("validate", { nodeId: "validate", iteration: previous }) : undefined;
  const rejection = previous >= 0 ? ctx.outputMaybe("review", { nodeId: "review", iteration: previous }) : undefined;
  const feedback = [
    failure && !failure.allPassed ? `VALIDATION FAILED:\n${failure.failingSummary}` : null,
    rejection && !rejection.approved ? `REVIEW REJECTED:\n${rejection.feedback}` : null,
  ].filter(Boolean).join("\n\n");
  const implementation = ctx.outputMaybe("implement", { nodeId: "implement", iteration: ctx.iteration });
  const namespace = { kind: "global", id: "global" } as const;

  return (
    <Workflow name="compound-build">
      <Sequence>
        <Loop until={done} maxIterations={maxIterations} onMaxReached="fail">
          <Sequence>
            <Task
              id="implement"
              output={implementSchema}
              agent={agents.smart}
              memory={{ recall: { namespace, query: `build-learnings ${plan} ${verify}`, topK: 5 } }}
            >
              {`Read the plan at "${plan}" and implement the next incomplete step(s).
Do not ask questions — the plan is the source of truth. Make focused, atomic edits.
${feedback ? `\nThe previous attempt was rejected. Fix this first:\n${feedback}` : ""}`}
            </Task>
            <Task id="validate" output={validateSchema} agent={agents.cheapFast}>
              {`Run: ${verify}
Report allPassed (boolean) and, if anything failed, a failingSummary an
implementer can act on. Do not fix anything — just report.`}
            </Task>
            <Task id="review" output={reviewSchema} agent={agents.smart}>
              {`Review the diff against the plan at "${plan}". Approve only if it
faithfully implements the plan, is correct, and ships nothing half-done.
Return approved (boolean) and feedback. Validation result this round:
${validate ? JSON.stringify(validate) : "(pending)"}`}
            </Task>
          </Sequence>
        </Loop>
        {/* Compounding: write down what made this build hard, for next time. */}
        <Task
          id="learning"
          output={learningSchema}
          agent={agents.cheapFast}
          memory={{ remember: { namespace, key: "build-learnings" } }}
        >
          {`In one or two sentences, capture the most reusable lesson from this
build — a gotcha, a convention, a command that mattered. This is saved to
cross-run memory so future builds recall it.

Plan: ${plan}
Command: ${verify}
Implementation: ${JSON.stringify(implementation)}
Validation: ${JSON.stringify(validate)}
Review: ${JSON.stringify(review)}`}
        </Task>
      </Sequence>
    </Workflow>
  );
});
