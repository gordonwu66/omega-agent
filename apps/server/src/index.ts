import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { createDb, failInFlightRuns } from "@omega/db";
import { createApp } from "./app.js";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { killAllSync, reapOrphans } from "./runtime/process.js";
import { activeRuns } from "./runs/writer.js";
import { adoptWorkflowDirs, migrateLegacyWorkflows } from "./services/workflows.js";
import { loadSettings } from "./settings.js";
import { attachSockets } from "./sockets.js";

const sql = createDb(env.databaseUrl);

// Boot recovery (SYSTEM_DESIGN §6, M8): in-flight runs cannot survive a
// restart, and their CLI children must not keep running (or spending).
try {
  const reaped = await reapOrphans();
  const failed = await failInFlightRuns(sql);
  if (reaped || failed.length) logger.warn({ reaped, failedRuns: failed.length }, "boot recovery");
  await migrateLegacyWorkflows(sql);
  await adoptWorkflowDirs(sql);
  await loadSettings(sql);
} catch (err) {
  logger.error({ err }, "boot recovery failed (is postgres up and migrated?)");
}

const app = createApp(sql);
const httpServer = createServer(getRequestListener(app.fetch));
const io = attachSockets(httpServer, sql);

httpServer.listen(env.port, () => {
  logger.info(
    { port: env.port, webOrigins: env.webOrigins, omegaRoot: env.omegaRoot },
    `omega server listening on http://localhost:${env.port}`,
  );
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal, activeRuns: activeRuns.size }, "shutting down");
  await Promise.race([
    Promise.all([...activeRuns.values()].map((r) => r.abort("server shutting down"))),
    new Promise((r) => setTimeout(r, 2_000)),
  ]);
  killAllSync();
  io.close();
  httpServer.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("exit", () => killAllSync());
