import type { RuntimeId } from "@omega/contracts";
import Image from "next/image";

export type AgentId = RuntimeId | "meta";

// GPT powers OMEGA. Existing direct GPT threads still have their own identity.
export const newChatAgents = ["meta", "claude", "codex"] as const;
export type NewChatAgent = (typeof newChatAgents)[number];

export function runtimeForAgent(agent: NewChatAgent): RuntimeId {
  return agent === "meta" ? "gpt" : agent;
}

export const agentNames: Record<AgentId, string> = {
  meta: "Omega",
  claude: "Claude",
  codex: "Codex",
  gpt: "GPT",
};

/** Decorative mark paired with a visible agent name. OMEGA owns its replies regardless of runtime. */
export function AgentMark({ agent }: { agent: AgentId }) {
  if (agent === "meta") {
    return (
      <span
        aria-hidden
        className="inline-block size-4 shrink-0 bg-current mask-[url(/brands/omega.svg)] mask-contain mask-center mask-no-repeat"
      />
    );
  }
  if (agent === "claude") {
    return (
      <span
        aria-hidden
        className="inline-block size-4 shrink-0 bg-white mask-[url(/brands/claude.svg)] mask-contain mask-center mask-no-repeat"
      />
    );
  }

  // The white Blossom occupies the middle half of the official square SVG.
  return (
    <span aria-hidden className="pointer-events-none relative inline-block size-4 shrink-0">
      <Image
        src="/brands/openai.svg"
        alt=""
        width={32}
        height={32}
        unoptimized
        className="absolute -left-2 -top-2 size-8 max-w-none"
      />
    </span>
  );
}

export function AgentLabel({ agent }: { agent: AgentId }) {
  return (
    <span className="inline-flex items-center gap-2 align-middle whitespace-nowrap">
      <AgentMark agent={agent} />
      {agentNames[agent]}
    </span>
  );
}
