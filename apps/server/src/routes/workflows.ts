import { Hono } from "hono";
import {
  createWorkflowInputSchema,
  runEvalsInputSchema,
  workflowListQuerySchema,
  startWorkflowRunInputSchema,
  writeEvalInputSchema,
  writeKnowledgeInputSchema,
  writeWorkflowFileInputSchema,
  writeWorkflowInputSchema,
} from "@omega/contracts";
import type { Db } from "@omega/db";
import { HttpError } from "../runs/thread-executor.js";
import {
  compareVersions,
  createWorkflow,
  getWorkflowDetail,
  listWorkflowFiles,
  listWorkflows,
  readDiff,
  readWorkflow,
  readWorkflowFile,
  runEvals,
  runWorkflow,
  writeEval,
  writeKnowledge,
  writeWorkflowFile,
  writeWorkflowSource,
} from "../services/workflows.js";
import { parseBody } from "./util.js";

/** Workflows (SYSTEM_DESIGN §7, §9). Each route is one meta-agent tool's front door. */
export function workflowRoutes(sql: Db): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    const parsed = workflowListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.message);
    return c.json(await listWorkflows(sql, parsed.data));
  });

  // create_workflow
  app.post("/", async (c) => {
    const input = await parseBody(c, createWorkflowInputSchema);
    const wf = await createWorkflow(sql, input);
    return c.json(await getWorkflowDetail(sql, wf.name), 201);
  });

  app.get("/:name", async (c) => c.json(await getWorkflowDetail(sql, c.req.param("name"), c.req.query("version"))));

  // On-disk files: list + reader (the workflows page shows the real directory).
  app.get("/:name/files", async (c) => c.json(await listWorkflowFiles(sql, c.req.param("name"))));
  app.get("/:name/file", async (c) => {
    const rel = c.req.query("path");
    if (!rel) throw new HttpError(400, "path is required");
    return c.json(await readWorkflowFile(sql, c.req.param("name"), rel));
  });

  // read_workflow
  app.get("/:name/source", async (c) => c.json(await readWorkflow(sql, c.req.param("name"), c.req.query("version"))));

  // write_workflow
  app.put("/:name/source", async (c) => {
    const { source, message } = await parseBody(c, writeWorkflowInputSchema);
    return c.json(await writeWorkflowSource(sql, c.req.param("name"), source, message));
  });

  // write_file (with a workflow name): any text file in the workflow repo
  app.put("/:name/files", async (c) => {
    const { path, content, message } = await parseBody(c, writeWorkflowFileInputSchema);
    return c.json(await writeWorkflowFile(sql, c.req.param("name"), path, content, message));
  });

  // legacy alias for knowledge/ — kept for the MCP server and older clients
  app.put("/:name/knowledge", async (c) => {
    const { path, content, message } = await parseBody(c, writeKnowledgeInputSchema);
    return c.json(await writeKnowledge(sql, c.req.param("name"), path, content, message));
  });

  // write_eval
  app.put("/:name/evals", async (c) => {
    const body = await parseBody(c, writeEvalInputSchema);
    return c.json(await writeEval(sql, c.req.param("name"), body.case, body.message));
  });

  // run_workflow
  app.post("/:name/runs", async (c) => {
    const input = await parseBody(c, startWorkflowRunInputSchema);
    return c.json(await runWorkflow(sql, c.req.param("name"), input), 202);
  });

  // run_evals
  app.post("/:name/evals/run", async (c) => {
    const input = await parseBody(c, runEvalsInputSchema);
    return c.json(await runEvals(sql, c.req.param("name"), input), 202);
  });

  // read_diff
  app.get("/:name/diff", async (c) => {
    const { v1, v2 } = c.req.query();
    if (!v1 || !v2) throw new HttpError(400, "v1 and v2 are required");
    return c.json(await readDiff(sql, c.req.param("name"), v1, v2));
  });

  // compare_versions
  app.get("/:name/compare", async (c) => {
    const { v1, v2 } = c.req.query();
    if (!v1 || !v2) throw new HttpError(400, "v1 and v2 are required");
    return c.json(await compareVersions(sql, c.req.param("name"), v1, v2));
  });

  return app;
}
