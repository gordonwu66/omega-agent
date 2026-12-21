import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RunSpec } from "../runtime/types.js";

/**
 * The meta-agent is a thread like any other (SYSTEM_DESIGN §10, kind=meta),
 * but it only runs on the in-process GPT harness: Omega's own system prompt
 * plus the harness's built-in tools (§5, §7). No CLI runtime, no MCP server.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const promptFile = path.join(here, "system-prompt.md");

export function metaSystemPrompt(): string {
  return readFileSync(promptFile, "utf8");
}

export interface WorkflowRef {
  id: string;
  name: string;
  title: string | null;
}

export function metaAgentSpec(workflow?: WorkflowRef | null): Pick<RunSpec, "appendSystemPrompt" | "harnessTools"> {
  // Tools are native function definitions in the harness — no MCP config.
  const label = workflow?.title?.trim() || workflow?.name;
  const scope = workflow
    ? `\n\n## Scoped workflow\n\nThe user referenced this workflow for the conversation:\n\n- name: \`${workflow.name}\`\n- id: \`${workflow.id}\`\n- title: ${label}\n- directory: \`workflows/${workflow.name}/\`\n\nUnless the user asks for another workflow or a new one, default the \`name\` argument of your tools to \`${workflow.name}\` and treat unscoped questions as being about this workflow.`
    : "";
  return { appendSystemPrompt: metaSystemPrompt() + scope, harnessTools: true };
}
