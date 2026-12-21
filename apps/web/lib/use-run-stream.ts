"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { Run, RunEvent, RunStatusPayload } from "@omega/contracts";

import { SERVER_URL } from "@/lib/server-url";

export { SERVER_URL };

/**
 * useRunStream (SYSTEM_DESIGN §12): socket join + replay + live events,
 * lastSeq-tracked lossless reconnect (§6).
 *
 * Losslessness: on (re)connect we `join {runId, lastSeq}` and buffer live
 * events that arrive before the replay ack, then merge everything by seq.
 */
export interface RunStreamState {
  status: "connecting" | "live" | "connected" | "error";
  run: Run | null;
  events: RunEvent[];
  lastSeq: number;
  error: string | null;
}

type Action =
  | { type: "reset"; run: Run | null }
  | { type: "connecting" }
  | { type: "replayed"; run: Run | null; events: RunEvent[] }
  | { type: "events"; events: RunEvent[] }
  | { type: "status"; payload: RunStatusPayload }
  | { type: "error"; error: string };

function reducer(state: RunStreamState, action: Action): RunStreamState {
  switch (action.type) {
    case "reset":
      return { status: "connecting", run: action.run, events: [], lastSeq: 0, error: null };
    case "connecting":
      return { ...state, status: state.events.length ? "connected" : "connecting", error: null };
    case "replayed": {
      // Replay ack: merge replayed + buffered live events by seq (dedup).
      const seen = new Map<number, RunEvent>();
      for (const e of action.events) seen.set(e.seq, e);
      for (const e of state.events) if (e.seq > (action.events.at(-1)?.seq ?? 0) || !seen.has(e.seq)) seen.set(e.seq, e);
      const events = [...seen.values()].sort((a, b) => a.seq - b.seq);
      return {
        ...state,
        status: "live",
        run: action.run ?? state.run,
        events,
        lastSeq: events.at(-1)?.seq ?? 0,
      };
    }
    case "events": {
      const merged = [...state.events];
      for (const e of action.events) {
        if (merged.some((m) => m.seq === e.seq)) continue;
        merged.push(e);
      }
      merged.sort((a, b) => a.seq - b.seq);
      return { ...state, events: merged, lastSeq: merged.at(-1)?.seq ?? state.lastSeq };
    }
    case "status":
      return {
        ...state,
        run: state.run?.id === action.payload.runId
          ? { ...state.run, status: action.payload.status, error: action.payload.error }
          : state.run,
      };
    case "error":
      return { ...state, status: "error", error: action.error };
  }
}

export function useRunStream(runId: string | null, initialRun: Run | null = null) {
  const [state, dispatch] = useReducer(reducer, {
    status: "connecting",
    run: initialRun,
    events: [],
    lastSeq: 0,
    error: null,
  } satisfies RunStreamState);
  const lastSeqRef = useRef(0);
  const socketRef = useRef<Socket | null>(null);
  const [socketReady, setSocketReady] = useState(false);

  useEffect(() => {
    lastSeqRef.current = 0;
    dispatch({ type: "reset", run: initialRun });
    if (!runId) return;

    const socket: Socket = io(SERVER_URL, { transports: ["websocket", "polling"] });
    socketRef.current = socket;

    const buffer: RunEvent[] = [];
    let joined = false;
    let bufferedStatus: RunStatusPayload | null = null;

    const join = () => {
      socket.emit(
        "join",
        { runId, lastSeq: lastSeqRef.current },
        (ack: { ok: boolean; error?: string; run?: Run; events?: RunEvent[] }) => {
          if (!ack?.ok) {
            dispatch({ type: "error", error: ack?.error ?? "join failed" });
            return;
          }
          joined = true;
          // Everything buffered while replay was in flight, merged by the reducer.
          dispatch({ type: "events", events: buffer.splice(0) });
          dispatch({ type: "replayed", run: ack.run ?? null, events: ack.events ?? [] });
          // A completion broadcast can arrive after getRun but before the join ack.
          // Apply it after replay has installed the run, without regressing a terminal snapshot.
          if (bufferedStatus && (ack.run?.status === "queued" || ack.run?.status === "running")) {
            dispatch({ type: "status", payload: bufferedStatus });
          }
          bufferedStatus = null;
        },
      );
    };

    socket.on("connect", () => {
      setSocketReady(true);
      dispatch({ type: "connecting" });
      join();
    });
    socket.on("disconnect", () => {
      setSocketReady(false);
      joined = false;
      dispatch({ type: "connecting" });
    });
    socket.on("run.event", (event: RunEvent) => {
      if (event.runId !== runId) return;
      if (joined) dispatch({ type: "events", events: [event] });
      else buffer.push(event);
    });
    socket.on("run.status", (payload: RunStatusPayload) => {
      if (payload.runId !== runId) return;
      if (joined) dispatch({ type: "status", payload });
      else bufferedStatus = payload;
    });
    socket.on("connect_error", (err: Error) => dispatch({ type: "error", error: err.message }));

    return () => {
      socket.emit("leave", { runId });
      socket.disconnect();
      socketRef.current = null;
    };
    // initialRun is captured on mount only, deliberately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const send = (event: string, payload: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const socket = socketRef.current;
      if (!socket?.connected) return resolve({ ok: false, error: "not connected" });
      socket.timeout(10_000).emit(event, payload, (err: unknown, res: Record<string, unknown>) => {
        resolve(err ? { ok: false, error: "timed out" } : (res ?? { ok: false }));
      });
    });

  return {
    ...state,
    socketReady,
    abort: (id: string) => send("run.abort", { runId: id }),
    steer: (id: string, text: string) => send("run.steer", { runId: id, text }),
    startTurn: (threadId: string, prompt: string, runtime?: string) =>
      send("run.start", { threadId, prompt, runtime }),
  };
}
