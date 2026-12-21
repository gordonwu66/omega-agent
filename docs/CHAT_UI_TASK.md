# Give Omega chat a monochrome terminal interface

Redesign `/` and `/threads/[id]` so developers can scan a conversation, inspect tool output and steer a run from the keyboard. Keep the animated ASCII Saturn as the focal point of an empty chat.

## Implementation guidelines

- Work in `apps/web`. Share the header and composer across `ChatShell`, `NewChat` and `Chat`. Preserve thread creation, runtime capabilities, streaming and replay. No API changes are needed.
- Scope the palette to chat, including menus, focus states, errors and status badges. Use black `#000`, sidebar `#090909`, composer `#101010`, borders `#282828`, primary text `#ededed` and secondary text `#a1a1a1`. Use no accent colors.
- Use monospace for prompts, commands, paths and metadata. Keep replies in the system sans-serif. Align the transcript and composer in one centered column up to 768 px wide.

## Acceptance criteria

- [ ] **Navigation.** The collapsible sidebar keeps New chat and the meta agent above threads grouped by recency. The active thread is distinct. Workflows, Reviews and Settings remain reachable. The header shows the current thread or New chat.
- [ ] **Empty state.** In `ChatWelcome`, replace the 520 × 320 px area with a responsive `SaturnMono` canvas capped at 308 × 179 px. Center it above “Omega” and one short, context-specific hint. Respect reduced motion. Hide the artwork when the first turn starts.
- [ ] **Conversation.** History and streaming turns use the same left-aligned layout with `❯` for user prompts, a distinct agent symbol and speaker labels. Remove right-aligned bubbles. Reconnecting preserves message order without duplicates.
- [ ] **Run details.** Group tool calls into expandable summaries with inspectable inputs, outputs and errors. Use `+` and `−` for available diffs. Show labeled run states, usage, cost and trace links when available. Preserve the estimate marker on computed costs.
- [ ] **Composer.** Keep one prompt visible at the bottom. Allow runtime selection before the first send. Disable submission for empty input or unavailable runtimes. During a run, expose Stop and show Steer only when supported.
- [ ] **Keyboard.** Enter submits, Shift+Enter inserts a newline and `/` opens applicable commands such as `/new`, `/trace` and `/stop`. Escape dismisses an open menu or drawer before it can stop a run.
- [ ] **Responsive layout.** At 375 px and desktop widths, all actions are keyboard accessible with visible focus. The sidebar becomes a drawer on mobile. Long paths, diffs and tool output never widen the page.
