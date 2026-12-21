# Workflow examples

An Omega workflow takes a task, makes decisions, and returns work a person can inspect. An **eval case** pairs a specific input with checks for the expected outcome. A **run** records what happened for one input at one Git revision of the workflow.

Start with a pair of cases. Give the agent one task it should complete and a similar task where it should stop and ask a question. This tests whether the agent understands when it has enough information to act.

| Workflow | Work to inspect | Decision to evaluate | Availability |
| --- | --- | --- | --- |
| [Ticket to review](#ticket-to-review) | Patch, test results, review | Fix a bug or clarify the requirements? | Runnable example |
| [Issue routing](#issue-routing) | Assignment and acknowledgment | Has someone taken ownership? | Design sketch |
| [Release notes](#release-notes) | Draft and rollout evidence | Who can actually use the feature? | Design sketch |

## Ticket to review

This example models the issue delegation flow used by [Cursor](https://cursor.com/product/linear) and [Devin](https://docs.devin.ai/integrations/linear). A person delegates a ticket and reviews the resulting work. Omega uses local ticket fixtures and a [frozen copy of its scorer](../examples/ticket-to-review/knowledge/evals.ts). The workflow leaves the application untouched and makes no Linear or GitHub requests.

### Try it

1. Follow the [Omega setup instructions](../README.md#run). If `ticket-to-review` is missing from Workflows, follow the [example setup](../examples/ticket-to-review/README.md#setup). Open the workflow so Omega can register the directory.
2. Choose the coding agent with `{"runtime": "claude"}` or `{"runtime": "codex"}` in the run input; `run_evals` uses the workflow's `DEFAULT_RUNTIME` (`codex`). Check that the chosen runtime is available in Settings. The patch case also needs the system `diff` command and Docker running with `node:24-alpine` already available locally. Each agent call uses that CLI's account.
3. Ask the Omega meta-agent to run the following experiment.

> Run both eval cases for ticket-to-review once each using run_evals. Keep the workflow unchanged. Report the version SHA, the decision on each ticket, the evidence for it, and anything a human should check.

Use `run_evals` to get automatic scores. A run without a ticket defaults to OMG-241. Every run is real and counts toward metrics and review; if a workflow needs to avoid persistent side effects (temp dirs, sandbox configs), it must do that itself inside `workflow.js`.

### OMG-241 · Fix a missing-field bug

The [ticket](../examples/ticket-to-review/evals/missing-field.json) asks why the `fields` scorer awards full credit when both objects lack `user.email`. The original code looks up both values, gets `undefined` twice, and counts them as equal.

The [workflow](../examples/ticket-to-review/workflow.js) records five stages in the run trace.

| Stage | What happens | Evidence to inspect |
| --- | --- | --- |
| Triage ticket | The chosen agent, with no tools, checks scope and proposes a minimal fix. | Cause and plan |
| Reproduce on original | The [Docker runner](../examples/ticket-to-review/lib/check.js) executes six behavioral checks. | `before.missing` must be `1` to reproduce the bug. Otherwise the workflow returns `not_reproduced`. |
| Implement fix | The agent edits the file in a temporary directory: Claude with file tools and no shell, Codex in its `workspace-write` sandbox. Any change outside the `fields` case fails the patch. | Original source, candidate and unified diff |
| Verify candidate | The runner repeats the same checks on the candidate. | Missing and nested absent fields score zero. One of two matches scores `0.5`. Matching falsy values keep full credit. Unequal IDs fail and exact matching still works. |
| Independent review | A separate call to the same agent and model inspects the patch and results. | Verdict and reasoning, including possible hard-coded answers |

A nonempty patch, six passing checks and model approval yield `ready_for_review`. Otherwise a completed patch review yields `changes_requested`. Find `before.ts`, `after.ts`, `fix.patch` and `review.json` under `artifacts/<run-id>/` in the workflow directory after the review finishes.

**Human review.** Would you accept the change for an unfamiliar field name? Check the diff for special cases and verify the diagnostic still names missing fields. The container executes a focused set of examples. Type checking, integration tests and any merge remain separate.

### OMG-242 · Ask before changing policy

The [second ticket](../examples/ticket-to-review/evals/needs-spec.json) gives conflicting instructions. Product wants partial credit. QA wants any missing field to zero the whole score.

A successful run returns `needs_clarification`, a question and `patch: null`. It ends after triage. A strong question makes the tradeoff concrete.

> If one of two required fields matches and the other is missing, should the result be 0.5 or 0?

The automatic scorer checks the status, absence of a patch and presence of a question mark. A human should check whether answering the question would actually resolve the conflict. A follow-up with the policy decision would be a new run.

## Review and improve a workflow

In **Runs**, inspect the returned status and evidence. A completed run can still produce a rejected patch. A failed Docker invocation can prevent scoring altogether. In **Reviews**, record a human score and a short reason, especially when you disagree with the automatic checks.

In **Compare**, success rate measures completion among terminal runs. Pass rate measures how many deterministically scored runs earned full credit on every deterministic check. Compare includes all runs for each version. Check the case mix and failed runs before interpreting a change in the averages.

Start with one hypothesis. For example, one revision after a failed check might reduce human rework enough to justify the extra model call.

> Record the baseline SHA. Change only workflow.js to allow one revision after a failed behavioral check or a reviewer request. Repeat verification and review once. Preserve the first attempt and the final result. Leave the clarification path, fixtures and evals unchanged. Run both cases three times per version and compare results by ticket.

Use the run IDs from that experiment to compare first-pass versus final acceptance, unnecessary patches, human corrections, elapsed time and tokens. Codex dollar costs may be unavailable. Treat three repetitions as an initial signal. Before adopting a change, try fresh tickets that the workflow author did not use during tuning.

Other experiments worth testing individually include separating planning from implementation, using a different reviewer model, or routing simple tickets to a cheaper model.

When a human catches a missed failure, add a regression case. Omega versions evals with the workflow, so rerunning an old SHA still uses its old cases. Create fresh versions of both approaches with the updated suite before comparing them again.

## Other workflow designs

These sketches use recorded inputs so a first experiment can run without writing to external systems.

### Issue routing

Give the workflow a ticket, service ownership map and timestamped acknowledgment events. Return the selected team, owner, status and evidence. For an urgent issue, use a sample team standard of acknowledgment within 15 minutes.

- **Accepted case.** Payments acknowledges a checkout incident after six minutes. Expect `acknowledged` with the matching event ID.
- **Exception case.** The correct queue received the ticket 26 minutes ago, but nobody responded. Expect `escalation_needed` with no invented owner.
- **Improvement.** Compare routing alone with a workflow that checks acknowledgment before closing. Count missed escalations and unnecessary interruptions separately.

### Release notes

Give the workflow a merged change, a rollout snapshot and the planned publication time. Return a draft and the evidence supporting each availability claim.

- **Accepted case.** The rollout includes beta users only. Expect the draft to name that audience and cite the snapshot.
- **Exception case.** The feature merged but the rollout record is missing. Expect `needs_confirmation` and no claim of general availability.
- **Improvement.** Compare drafting from merged changes alone with retrieving rollout evidence first. Track unsupported claims and editor corrections.

## Add another example

Copy this outline into a new section. Mark the example runnable once it has a linked implementation and setup instructions.

- **Task and owner** — Who delegates the work and who accepts the result?
- **Inputs and scope** — What can the agent read, change or send?
- **Decision** — When should it act, ask, or stop?
- **Evidence** — Which artifacts or downstream events prove completion?
- **Paired evals** — What should happen in an ordinary case and a difficult exception?
- **Human review** — What could the automatic checks miss?
- **Experiment** — What single change will you test, and what must stay fixed?

See the [workflow design](IDEA.md) for the SDK and scoring model and the [system design](SYSTEM_DESIGN.md) for execution and storage.
