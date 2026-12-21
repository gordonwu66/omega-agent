import type { Server as HttpServer } from "node:http";
import { Server as SocketServer } from "socket.io";
import {
  abortPayloadSchema,
  joinPayloadSchema,
  socketStartPayloadSchema,
  steerPayloadSchema,
  type JoinAck,
  type SimpleAck,
  type SteerAck,
} from "@omega/contracts";
import { getRun, listEvents, type Db } from "@omega/db";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { HttpError, startThreadRun } from "./runs/thread-executor.js";
import { activeRuns, runRoom, setSocketServer } from "./runs/writer.js";

type Ack<T> = ((res: T) => void) | undefined;

/**
 * Socket.IO on the same http.Server as Hono (SYSTEM_DESIGN §4, §8).
 * Single namespace, one room per run. Every run event goes out on the
 * `run.event` channel with its `seq`; status changes on `run.status`.
 *
 * Lossless reconnect: `join {runId, lastSeq}` joins the room *first*, then
 * returns every persisted event with seq > lastSeq in the ack. The client
 * buffers live events until the ack arrives and merges by seq, so nothing
 * emitted between the query and the join can be lost or reordered.
 */
export function attachSockets(httpServer: HttpServer, sql: Db): SocketServer {
  const io = new SocketServer(httpServer, {
    cors: { origin: env.webOrigins },
  });
  setSocketServer(io);

  io.on("connection", (socket) => {
    logger.debug({ socketId: socket.id }, "socket connected");
    socket.emit("hello", { serverTime: new Date().toISOString() });

    socket.on("ping", (_payload: unknown, ack?: (pong: string) => void) => {
      ack?.("pong");
    });

    socket.on("join", async (payload: unknown, ack: Ack<JoinAck>) => {
      const parsed = joinPayloadSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: parsed.error.message });
      const { runId, lastSeq } = parsed.data;
      await socket.join(runRoom(runId));
      const run = await getRun(sql, runId);
      if (!run) return ack?.({ ok: false, error: "run not found" });
      const events = await listEvents(sql, runId, lastSeq);
      ack?.({ ok: true, run, events });
    });

    socket.on("leave", async (payload: { runId?: string }) => {
      if (payload?.runId) await socket.leave(runRoom(payload.runId));
    });

    socket.on("run.start", async (payload: unknown, ack: Ack<SimpleAck>) => {
      const parsed = socketStartPayloadSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: parsed.error.message });
      try {
        const { threadId, ...input } = parsed.data;
        const run = await startThreadRun(sql, threadId, input);
        await socket.join(runRoom(run.id));
        ack?.({ ok: true, runId: run.id });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof HttpError ? err.message : String(err) });
      }
    });

    socket.on("run.abort", async (payload: unknown, ack: Ack<SimpleAck>) => {
      const parsed = abortPayloadSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: parsed.error.message });
      const active = activeRuns.get(parsed.data.runId);
      if (!active) return ack?.({ ok: false, error: "run is not active" });
      await active.abort();
      ack?.({ ok: true });
    });

    // Capability-gated per runtime and rejected for workflow runs (§2, §8).
    socket.on("run.steer", async (payload: unknown, ack: Ack<SteerAck>) => {
      const parsed = steerPayloadSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: parsed.error.message });
      const active = activeRuns.get(parsed.data.runId);
      if (!active) return ack?.({ ok: false, error: "run is not active", retryAsNextTurn: true });
      if (active.kind === "workflow") return ack?.({ ok: false, error: "workflow runs are abort-only" });
      if (!active.steer) return ack?.({ ok: false, error: "this runtime does not support steering" });
      const ok = await active.steer(parsed.data.text);
      ack?.(ok ? { ok: true } : { ok: false, error: "steering not accepted (turn finishing)", retryAsNextTurn: true });
    });

    socket.on("disconnect", (reason) => {
      logger.debug({ socketId: socket.id, reason }, "socket disconnected");
    });
  });

  return io;
}
