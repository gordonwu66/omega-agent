import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  runtimeCapabilities,
  runtimeIdSchema,
  updateSettingsInputSchema,
  type Health,
  type RuntimeId,
  type Runtimes,
  type SettingsInfo,
} from "@omega/contracts";
import { checkDb, listPricing, type Db } from "@omega/db";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { reviewRoutes, runRoutes } from "./routes/runs.js";
import { threadRoutes } from "./routes/threads.js";
import { errorResponse } from "./routes/util.js";
import { workflowRoutes } from "./routes/workflows.js";
import { runtimeModels } from "./runtime/models.js";
import { getRuntime } from "./runtime/registry.js";
import { globalSpanSemaphore, runSemaphore } from "./runs/workflow-executor.js";
import { activeRuns } from "./runs/writer.js";
import { liveChildCount } from "./runtime/process.js";
import { getGptMaxIterations, getJudgeSettings, setGptMaxIterations, setJudgeSettings } from "./settings.js";
import { parseBody } from "./routes/util.js";

const RUNTIME_IDS = runtimeIdSchema.options;

export function createApp(sql: Db): Hono {
  const app = new Hono();

  app.use("*", cors({ origin: env.webOrigins }));

  app.get("/", (c) =>
    c.json({ name: "omega-server", version: "0.0.0", omegaRoot: env.omegaRoot }),
  );

  app.get("/health", async (c) => {
    const [db, runtimes] = await Promise.all([
      checkDb(sql),
      Promise.all(RUNTIME_IDS.map((id: RuntimeId) => getRuntime(id).probe())),
    ]);
    const body: Health = {
      status: db.connected ? "ok" : "degraded",
      uptimeSec: Math.round(process.uptime()),
      db,
      runtimes,
    };
    return c.json(body, db.connected ? 200 : 503);
  });

  app.get("/runtimes", async (c) => {
    const body: Runtimes = await Promise.all(
      RUNTIME_IDS.map(async (id: RuntimeId) => {
        const [probe, models] = await Promise.all([getRuntime(id).probe(), runtimeModels(id)]);
        return { ...probe, capabilities: runtimeCapabilities[probe.id], ...models };
      }),
    );
    return c.json(body);
  });

  async function settingsBody(): Promise<SettingsInfo & { live: Record<string, number> }> {
    return {
      omegaRoot: env.omegaRoot,
      workspaceDir: env.workspaceDir,
      workflowsDir: env.workflowsDir,
      concurrency: {
        maxConcurrentRuns: env.maxConcurrentRuns,
        maxConcurrentSpans: env.maxConcurrentSpans,
        maxSpansPerRun: env.maxSpansPerRun,
      },
      claude: { allowedTools: [...env.claudeAllowedTools], permissionMode: env.claudePermissionMode },
      codex: { sandbox: env.codexSandbox },
      judge: getJudgeSettings(),
      gpt: { model: env.gptModel, auth: env.gptAuth, maxIterations: getGptMaxIterations() },
      pricing: await listPricing(sql),
      live: {
        activeRuns: activeRuns.size,
        workflowRunsRunning: runSemaphore.inUse,
        workflowRunsQueued: runSemaphore.waiting,
        spansRunning: globalSpanSemaphore.inUse,
        spansQueued: globalSpanSemaphore.waiting,
        childProcesses: liveChildCount(),
      },
    };
  }

  app.get("/settings", async (c) => c.json(await settingsBody()));

  app.patch("/settings", async (c) => {
    const input = await parseBody(c, updateSettingsInputSchema);
    if (input.judge) await setJudgeSettings(sql, input.judge);
    if (input.gpt?.maxIterations !== undefined) {
      await setGptMaxIterations(sql, input.gpt.maxIterations);
    }
    return c.json(await settingsBody());
  });

  app.route("/threads", threadRoutes(sql));
  app.route("/runs", runRoutes(sql));
  app.route("/reviews", reviewRoutes(sql));
  app.route("/workflows", workflowRoutes(sql));

  app.notFound((c) => c.json({ error: "not found", path: c.req.path }, 404));

  app.onError((err, c) => {
    const handled = errorResponse(c, err);
    if (handled) return handled;
    logger.error({ err, path: c.req.path }, "request failed");
    return c.json({ error: err.message }, 500);
  });

  return app;
}
