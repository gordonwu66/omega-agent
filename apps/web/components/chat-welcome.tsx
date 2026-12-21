"use client";

import { WelcomeAnimation } from "@/components/welcome-animation";
import {
  AgentLabel,
  AgentMark,
  agentNames,
  newChatAgents,
  type AgentId,
  type NewChatAgent,
} from "@/components/agent-identity";
import { cn } from "@/lib/utils";

type WelcomeProps =
  | {
      agent: NewChatAgent;
      availableAgents: readonly NewChatAgent[];
      onAgentChange: (agent: NewChatAgent) => void;
    }
  | { agent: AgentId; availableAgents?: never; onAgentChange?: never };

/** Keep the canvas mounted while switching agents. Existing threads have a fixed recipient. */
export function ChatWelcome({ agent, availableAgents, onAgentChange }: WelcomeProps) {
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-3 py-4 text-center"
      style={{ fontFamily: "var(--font-geist-mono)" }}
    >
      <WelcomeAnimation />

      {onAgentChange ? (
        <fieldset className="mt-1 flex min-w-0 max-w-full flex-wrap justify-center gap-1 rounded-lg border border-border bg-card p-1">
          <legend className="sr-only">Choose agent</legend>
          {newChatAgents.map((id) => {
            const available = availableAgents.includes(id);
            return (
              <label key={id} title={available ? undefined : `${agentNames[id]} unavailable`}>
                <input
                  className="peer sr-only"
                  type="radio"
                  name="chat-agent"
                  value={id}
                  checked={available && id === agent}
                  disabled={!available}
                  onChange={() => onAgentChange(id)}
                />
                <span
                  className={cn(
                    "flex min-h-9 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs whitespace-nowrap text-muted-foreground transition-colors select-none sm:gap-2 sm:px-3 pointer-coarse:min-h-11",
                    "peer-focus-visible:ring-1 peer-focus-visible:ring-ring",
                    available
                      ? "cursor-pointer hover:bg-[#191919] hover:text-foreground"
                      : "cursor-not-allowed opacity-45",
                    available && id === agent && "bg-[#262626] text-foreground ring-1 ring-inset ring-[#3a3a3a] hover:bg-[#262626]",
                  )}
                >
                  <AgentMark agent={id} />
                  {agentNames[id]}
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : (
        <div className="text-xs text-foreground">
          <AgentLabel agent={agent} />
        </div>
      )}

      <p className="max-w-sm text-xs leading-5 text-muted-foreground">
        {agent === "meta"
          ? "Orchestrate agents or manage your workflows"
          : `Work with ${agentNames[agent]}.`}
      </p>
    </div>
  );
}
