"use client";

import type { RuntimeProbe } from "@omega/contracts";
import { fetchHealth, fetchRuntimes, fetchSettings } from "@/lib/client-api";
import { useResource } from "@/lib/use-resource";
import { GptSettings } from "@/components/gpt-settings";
import { JudgeSettingsForm } from "@/components/judge-settings";
import { WelcomeAnimationPicker } from "@/components/welcome-animation";
import { SocketStatus } from "@/components/socket-status";
import { PageHeader } from "@/components/page-header";
import { KV } from "@/components/kv";
import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Settings (SYSTEM_DESIGN §12): probes, allowlists, caps, pricing. */
export default function SettingsPage() {
  const { data } = useResource(
    () =>
      Promise.all([fetchHealth(), fetchRuntimes(), fetchSettings()]).then(
        ([health, runtimes, settings]) => ({ health, runtimes, settings }),
      ),
    [],
  );
  const health = data?.health ?? null;
  const runtimes = data?.runtimes ?? null;
  const settings = data?.settings ?? null;
  return (
    <div className="mx-auto w-full max-w-3xl px-6 pb-12">
      <PageHeader
        title="Settings"
        description="Customize chat and review runtimes, tool policies, concurrency limits, and model pricing."
      />

      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
              Chat welcome animation
            </CardTitle>
            <CardDescription>
              Choose the animation shown in empty chats. Your choice is saved on this device.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <WelcomeAnimationPicker />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
              Runtimes
            </CardTitle>
          </CardHeader>
          <CardContent>
            {(runtimes ?? health?.runtimes ?? []).map((probe: RuntimeProbe & { capabilities?: unknown }) => (
              <KV key={probe.id} label={probe.id}>
                <span className="inline-flex items-center gap-2">
                  <span className="text-muted-foreground">{probe.available ? probe.version : probe.error}</span>
                  <StatusBadge status={probe.available ? "available" : "unavailable"} />
                </span>
              </KV>
            ))}
            <SocketStatus />
          </CardContent>
        </Card>

        {settings ? (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  LLM judge
                </CardTitle>
                <CardDescription>
                  Set the default judge for new eval runs across all workflows. Choices in an eval case take precedence.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {settings.judge ? (
                  <JudgeSettingsForm initial={settings.judge} runtimes={runtimes ?? []} />
                ) : (
                  <p className="text-sm text-muted-foreground">The connected server does not support judge settings.</p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Paths
                </CardTitle>
              </CardHeader>
              <CardContent>
                <KV label="omega root">{settings.omegaRoot}</KV>
                <KV label="workspace">{settings.workspaceDir}</KV>
                <KV label="workflows">{settings.workflowsDir}</KV>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Meta-agent harness (gpt)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <GptSettings
                  model={settings.gpt.model}
                  auth={settings.gpt.auth}
                  maxIterations={settings.gpt.maxIterations}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Claude allowlist
                </CardTitle>
              </CardHeader>
              <CardContent>
                <KV label="permission mode">{settings.claude.permissionMode}</KV>
                <KV label="allowed tools">{settings.claude.allowedTools.join(", ")}</KV>
                <p className="pt-3 text-xs text-muted-foreground">
                  Print mode cannot answer permission prompts — tools outside this list are denied (§5).
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Codex sandbox
                </CardTitle>
              </CardHeader>
              <CardContent>
                <KV label="sandbox">{settings.codex.sandbox}</KV>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Concurrency
                </CardTitle>
              </CardHeader>
              <CardContent>
                {Object.entries(settings.concurrency).map(([k, v]) => (
                  <KV key={k} label={k}>
                    {v as number}
                  </KV>
                ))}
                <p className="pb-4 pt-3 text-xs text-muted-foreground">
                  Overflow is backpressure (agent() awaits), never an error.
                </p>
                <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Live
                </div>
                {Object.entries(settings.live).map(([k, v]) => (
                  <KV key={k} label={k}>
                    {v as number}
                  </KV>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Model pricing · $/Mtok
                </CardTitle>
              </CardHeader>
              <CardContent>
                {settings.pricing.map((p) => (
                  <KV key={p.model} label={p.model}>
                    in {p.inputPerMtok} · out {p.outputPerMtok} · cache read {p.cacheReadPerMtok ?? "–"}
                  </KV>
                ))}
                <p className="pt-3 text-xs text-muted-foreground">
                  Only used for tokens-only runtimes (codex). Claude cost is reported by the CLI; models not
                  listed show cost as unknown — never estimated.
                </p>
              </CardContent>
            </Card>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Server unreachable.</p>
        )}
      </div>
    </div>
  );
}
