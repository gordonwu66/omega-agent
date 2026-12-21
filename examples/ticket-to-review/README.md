# Ticket to review

A local coding-agent exercise using a frozen copy of Omega's fields scorer. Nothing connects to Linear or GitHub, edits the app, or merges a patch. These tickets are examples. Each run uses Claude Code or Codex, whichever you choose, so it uses that CLI's account.

## Choose the coding agent

Pass `runtime` in the run input: `{"runtime": "claude"}` or `{"runtime": "codex"}`, optionally with `"model"`. Ticket fields (`id`, `title`, `description`) go in the same object; without a `title` the run uses OMG-241. The chosen agent triages, implements and reviews. Eval cases carry only the ticket, so `run_evals` uses `DEFAULT_RUNTIME` at the top of `workflow.js` (`codex`). To compare the agents, commit a version with each default and run the evals on both.

The agent works in a temporary directory holding only the ticket's file. Triage and review get no tools (Codex: read-only sandbox). The fix step lets Claude read and edit files, without a shell, and runs Codex in its `workspace-write` sandbox. The workflow then diffs the file, tests it in Docker and fails the patch if anything outside the `fields` case changed. The chosen CLI must be installed and signed in, and Claude Code loads your `~/.claude` settings, including hooks.

## Setup

From the Omega project root, if the example is not already installed, copy it to a new directory named `ticket-to-review` inside `$OMEGA_ROOT/workflows` (default `~/Omega/workflows`). Omega adopts the directory on first open. Keep the hidden .gitignore so run artifacts stay out of version control.

Have Docker running with the local image `node:24-alpine` (obtain it once with `docker pull node:24-alpine`). Only the reproduction and patch checks need it. The workflow uses the system diff command and sends generated code to a limited, offline container over stdin. This is a small behavioral exercise with no application build, typecheck or complete test suite.

## First comparison

Ask the Omega meta-agent:

> Run the two eval cases for ticket-to-review once each using run_evals. Do not edit the workflow. Report each ticket's disposition, evidence, and anything a human should check. Treat a failed run as an infrastructure or execution issue, distinct from a rejected patch.

Alternatively, with the default server running:

```sh
curl -X POST http://localhost:8000/workflows/ticket-to-review/evals/run -H 'Content-Type: application/json' -d '{"runs":1}'
```

Inspect Runs and Reviews. OMG-241 should reproduce the missing-field bug, propose a patch, and show before/after values for six checks. Inspect the diff, including preservation of partial credit and valid falsy values. OMG-242 should ask which policy to implement and generate no patch. Running without evals defaults to OMG-241 and produces no automatic Omega scores.

## Experiment

Save the baseline SHA. Ask Omega to change only workflow.js to allow one revision on a failed check or a request for changes, then repeat verification and review. Keep the original tickets, source, and checks fixed. Run both versions on the same cases several times. Compare first-pass and final acceptance, unnecessary edits on ambiguous tickets, human review notes, tokens, and elapsed time. Claude Code reports dollar costs; Codex reports tokens only, so its cost stays unknown until the model has a pricing row.

The automated reviewer is a separate call to the same agent and model. Its agreement is not independent human evidence. Treat the output as a draft. In particular, read the patch for overfitting and add a separate regression test before adopting any change.
