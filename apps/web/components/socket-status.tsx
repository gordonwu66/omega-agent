"use client";

import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { StatusBadge } from "@/components/status-badge";
import { KV } from "@/components/kv";
import { SERVER_URL } from "@/lib/server-url";

type State = "connecting" | "connected" | "disconnected";

export function SocketStatus() {
  const [state, setState] = useState<State>("connecting");
  const [serverTime, setServerTime] = useState<string | null>(null);

  useEffect(() => {
    const socket: Socket = io(SERVER_URL, {
      transports: ["websocket", "polling"],
    });
    socket.on("connect", () => setState("connected"));
    socket.on("disconnect", () => setState("disconnected"));
    socket.on("connect_error", () => setState("disconnected"));
    socket.on("hello", (payload: { serverTime: string }) => {
      setServerTime(payload.serverTime);
    });
    return () => {
      socket.disconnect();
    };
  }, []);

  return (
    <KV label="socket.io">
      <span className="inline-flex items-center gap-2">
        {serverTime ? (
          <span className="text-xs text-muted-foreground">
            {new Date(serverTime).toLocaleTimeString()} ·
          </span>
        ) : null}
        <StatusBadge status={state} />
      </span>
    </KV>
  );
}
