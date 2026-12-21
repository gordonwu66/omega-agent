import type { Context } from "hono";
import type { z } from "zod";
import { HttpError } from "../runs/thread-executor.js";

export async function parseBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  const body = await c.req.json().catch(() => ({}));
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.message);
  return parsed.data;
}

export function errorResponse(c: Context, err: unknown) {
  if (err instanceof HttpError) {
    return c.json({ error: err.message, ...(err.details ? { details: err.details } : {}) }, err.status);
  }
  return null;
}
