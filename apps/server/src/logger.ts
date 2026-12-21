import pino from "pino";
import { env } from "./env.js";

export const logger = pino(
  env.nodeEnv === "production"
    ? { level: process.env.LOG_LEVEL ?? "info" }
    : {
        level: process.env.LOG_LEVEL ?? "debug",
        transport: { target: "pino-pretty", options: { colorize: true } },
      },
);
