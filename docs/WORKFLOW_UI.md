# Workflows and Inbox

These proposed layouts follow [Ticket to review](WORKFLOW_EXAMPLES.md) from launch to human review. The runs, timings, scores, and patches are illustrative. Each wireframe shows the content area inside Omega's existing app shell.

**Workflows** starts with a workflow and its history. **Inbox** starts with a decision waiting for a reviewer. Both open the same [run inspector](#run-inspector), so a reviewer can investigate a result without losing their place in the queue.

[Workflows](#workflows) · [Workflow detail](#workflow-detail) · [Run configuration](#run-configuration) · [Run inspector](#run-inspector) · [Trace](#trace) · [Inbox](#inbox) · [Review composer](#review-composer)

## Workflows

Use the AWS console's resource browser pattern. Give the full width of the workspace to a sortable table. Clicking a workflow opens its full page.

```text
Workflows (4)                  [Refresh]  [Actions v]  [Run]  [+ New workflow]

[ Find workflows by name...          ]  [Last status v]          [Columns v]

    Name                     Last status    Last run v    Runs    Latest SHA
-----------------------------------------------------------------------------
(*) Ticket to review         Completed              2m     128    a3f0d21
( ) Research synthesis       Running                4m      42    6be1ca8
( ) PR reviewer              Failed                 1h      86    e91b220
( ) Customer classification  Never run               -       0    91ca212

----------------------------------- == --------------------------------------

Ticket to review                                    [Open workflow]  [Close]
Recent runs    Details    Versions
-----------

Run          Case          Status        Version    Duration    Cost    Started
------------------------------------------------------------------------------
33b28ce1     OMG-241       Completed     a3f0d21         52s   $0.19         2m
488fed92     OMG-242       Completed     a3f0d21         38s   $0.12         4m
9fc20d34     OMG-241       Failed        613cba2          8s   $0.02         1h
```

### Selection and navigation

- **Click the row or the name link** to open the full workflow page. Run IDs link straight to the inspector and support opening in a new tab.
- The list has no row selection or preview pane. Run, Run evals, Compare versions, and Copy workflow name live on the workflow page. Keep **New workflow** available at all times on the list.

### Table behavior

Default to most recent execution first. Keep the header visible when scrolling. Let users hide optional columns and remember their choices. The latest SHA identifies the current workflow revision. The Version column in Recent runs identifies the revision actually executed.

Sort and filter across the full collection before pagination. When only a partial count is available, show a lower bound such as `25+`. Use **Load more** with the existing cursor API. On narrow screens, open the workflow page directly.

## Workflow detail

Expand the same selected workflow into a dedicated page. Keep the breadcrumb, summary, and launch controls in place across tabs. Back returns to the same filters, selection, and scroll position.

```text
Workflows / Ticket to review

Ticket to review                                [Refresh]  [Actions v]  [Run]
-----------------------------------------------------------------------------
Name                     Latest SHA       Total runs       Lifetime cost
ticket-to-review         a3f0d21                 128              $18.42

Runs       Versions       Files       Compare
----

[ Search runs...          ]       [Status v]    [Version v]    [Case v]

Run          Case          Status        Version    Duration    Cost  Started v
------------------------------------------------------------------------------
33b28ce1     OMG-241       Completed     a3f0d21         52s   $0.19         2m
488fed92     OMG-242       Completed     a3f0d21         38s   $0.12         4m
9fc20d34     OMG-241       Failed        613cba2          8s   $0.02         1h
```

Select a run to inspect it. Select a version to filter the history, or choose two versions to compare. The **Files** view should distinguish local changes from committed source. If local changes block execution, explain why beside **Run**.

## Run configuration

Open a sheet over the right edge of the current page. Keep the selected workflow and revision visible.

```text
Run workflow                              [x]
---------------------------------------------
Ticket to review                    @ a3f0d21

Input                       [ Form | JSON ]

Runtime
[ Codex                                   v ]

Title
[ Fix missing field handling                ]

Description
[ Preserve valid falsy values when checking ]
[ whether a field is present.               ]

> Advanced options

---------------------------------------------
                           [Cancel]    [Run]
```

Use the existing input schema for the form and validation. Preserve edits when switching between Form and JSON. **Run with changes** starts with a prior run's input. Show the target revision explicitly when it differs from the original.

## Run inspector

Lead with the result for completed runs. Open the live trace for active runs and focus the failing span when an execution fails.

```text
Ticket to review / 33b28ce1                            [Run again]   [...]

Completed    a3f0d21    OMG-241    52.3s    $0.19    14.2k tokens

Output       Trace       Transcript       Scores       Events
------
                                             |
Result              [Preview | JSON]  [Copy] | Input
                                             | > 4 fields
Patch generated                              |
                                             | Evaluation
The patch preserves valid falsy values       | Deterministic        1.00
while checking for missing fields.           | Judge                0.87
                                             | Human                   -
v Patch                                      |
  - if (!value) return false;                | Review
  + if (value == null) return false;         | Pending
                                             |
v Verification                               | Comments                2
  6 checks passed                            |
```

Keep execution status, automated evaluation, and human verdict separate. A completed run can produce a patch that a reviewer rejects. Show unknown cost as a dash, and label estimates.

| Output type | Preview |
| --- | --- |
| Text or Markdown | Readable document |
| JSON object | Expandable fields |
| Repeated records | Table |
| Source code or patch | Highlighted code or unified diff |
| Unknown format | Formatted raw value |

Always offer the original result and a copy action. Put long transcripts and raw events in their own tabs so they never push the result below the fold.

## Trace

Select a span on the left to inspect its evidence on the right.

```text
Trace                                     52.3s      [Errors]  [Comments]
-------------------------------------------------------------------------
                               |
v ticket-to-review       52.3s | implement
  |-- triage              3.2s | Agent / Codex
  |-- reproduce           4.1s |
  |-- v implement        31.8s | 31.8s    8,240 tokens    $0.12
  |     |-- read_file     0.1s |
  |     |-- edit_file     0.3s | Input    Output    Logs    Comments (2)
  |     '-- run_tests     3.2s | -----
  |-- verify              5.1s |
  '-- review              8.1s | Fix missing field handling.
                               | Preserve partial credit and valid
                               | falsy values.
                               |
                               | [Open transcript]   [Add comment]
```

Link directly to spans and carry the selection into the transcript when a matching call exists. During live execution, keep the selected span in focus as new events arrive.

## Inbox

Keep the queue on the left and open one complete result on the right. Pin the review composer below the scrollable evidence.

```text
Inbox   12                    [Pending v]    [Search reviews...]   [Filter]
--------------------------------------------------------------------------
                        |
Today                   | Ticket to review                     [Prev][Next]
                        | OMG-241   a3f0d21   33b28ce1   2m
> Ticket to review   2m |
  OMG-241               | Output    Trace    Transcript    Scores    Events
  Patch generated       | ------
                        |
  Ticket to review   4m | Patch generated
  OMG-242               |
  Clarification needed  | The patch preserves valid falsy values while
                        | checking for missing fields.
  Research synthesis 1h |
  Market research       | v Patch
  Report generated      |   - if (!value) return false;
                        |   + if (value == null) return false;
Yesterday               |
                        | v Verification
  PR reviewer        1d |   6 checks passed
  PR #182               | -------------------------------------------------
  Changes requested     | > Review criteria                           0 / 3
                        | [ Add feedback...                               ]
                        | [Accept]   [Mixed]   [Reject]               [Skip]
```

Keep drafts, filters, and queue position when switching items. Open comments at their associated span. For independent review, keep automated scores behind **Scores** until the reviewer chooses to see them.

On narrow screens, show the queue and selected run as separate views. Returning to the queue restores the selected row and scroll position.

## Review composer

Keep the verdict accessible while the reviewer reads. Expand criteria in place when the case defines them. The five-point controls below illustrate one possible scale.

```text
v Review criteria                                           2 / 3

  Correctness                              ( ) ( ) ( ) ( ) (x)
  Completeness                             ( ) ( ) ( ) (x) ( )
  Clarity                                  ( ) ( ) ( ) ( ) ( )

  + Add custom score

[ The patch handles false and zero. Add a regression test.      ]

[Accept]   [Mixed]   [Reject]                              [Skip]
```

Selecting a verdict submits it with the summary. Advance only after the save succeeds. If saving fails, keep the draft and selection in place. Distinguish **Skip**, which changes review status, from **Next**, which only moves through the queue.

| Proposed shortcut | Action |
| --- | --- |
| `J` / `K` | Next / previous review |
| `T` | Switch between output and trace |
| `C` | Start a comment on the selected run or span |
| `?` | Show shortcuts |

Disable single-key shortcuts while typing.

## Component boundaries

| Component | Responsibility |
| --- | --- |
| `WorkflowTable`, `WorkflowToolbar` | Sort, filter, column choices, row navigation, refresh, new workflow |
| `RunTable` | Shared run history |
| `WorkflowRunSheet` | Schema form, JSON editor, validation, launch |
| `RunInspector` | Shared run header, selected tab, selected span |
| `ValueViewer` | Preview, raw value, copy |
| `SpanTree`, `SpanInspector` | Trace navigation, call details, targeted comments |
| `ReviewQueue` | Selection, navigation, pending and historical views |
| `ReviewComposer` | Criteria, draft summary, verdict, skip, save errors |

Start by extracting the inspector from the run page and reusing the existing transcript, span trace, and comment components. Mount it in Inbox alongside the queue and composer. Keep the selected run, tab, and span in the URL so links and browser history restore the relevant evidence.
