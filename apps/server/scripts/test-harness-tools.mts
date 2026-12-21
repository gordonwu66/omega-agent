/**
 * Harness file/bash tool integration checks (no server, no DB, no LLM):
 * confinement to the Omega root, offset reads, write/edit, auto-commit.
 *
 *   pnpm --filter @omega/server test:tools
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`ok - ${msg}`);
}

async function expectThrow(fn: () => Promise<unknown>, msg: string): Promise<void> {
  let threw = false;
  try {
    await fn();
  } catch {
    threw = true;
  }
  assert(threw, msg);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "omega-tools-"));
process.env.OMEGA_ROOT = path.join(tmp, "Omega");
const root = process.env.OMEGA_ROOT;

const wfDir = path.join(root, "workflows", "demo");
mkdirSync(wfDir, { recursive: true });
writeFileSync(
  path.join(wfDir, "workflow.js"),
  `export default async function ({ input }) {\n  return { hello: input?.name ?? "world" };\n}\n`,
);
writeFileSync(path.join(wfDir, ".gitignore"), "artifacts/\nnode_modules/\n");
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: wfDir });
execFileSync("git", ["add", "-A"], { cwd: wfDir });
execFileSync("git", ["-c", "user.name=Omega", "-c", "user.email=omega@localhost", "commit", "-q", "-m", "init"], { cwd: wfDir });

const { findTool } = await import("../src/harness/tools.js");
const ctx = { cwd: path.join(root, "workflows") };
const run = async (name: string, input: Record<string, unknown>) => {
  const t = findTool(name);
  if (!t) throw new Error(`missing tool ${name}`);
  return t.run(input, ctx);
};
const commits = (cwd = wfDir) =>
  execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd }).toString().trim();
const dirty = (cwd = wfDir) =>
  execFileSync("git", ["status", "--porcelain"], { cwd }).toString().trim();

// Tool surface exists
for (const name of ["bash", "read_file", "write_file", "edit_file"]) {
  assert(findTool(name), `tool ${name} registered`);
}

// read_file with offsets
const r1 = await run("read_file", { path: "workflows/demo/workflow.js", offset: 2, limit: 1 });
assert(r1.includes("1\t") === false && r1.includes("2\t") && r1.includes("return { hello"), "read_file offset/limit returns the right numbered line");
const r2 = await run("read_file", { path: path.join(wfDir, "workflow.js") }).catch(() => "ERR");
assert(r2 === "ERR", "read_file refuses a missing file");
const r3 = await run("read_file", { path: "workflows/demo/workflow.js", offset: 999 });
assert(r3.includes("past the end"), "read_file offset past end is reported");

// write_file creates + auto-commits inside a workflow repo
const before = Number(commits());
const w = await run("write_file", { path: "workflows/demo/knowledge/spec.md", content: "# Spec\nline two\nline two\n", message: "add spec" });
assert(w.includes("committed"), `write_file auto-commits (${w})`);
assert(Number(commits()) === before + 1, "write_file created one commit");
assert(dirty() === "", "workflow tree is clean after write_file");
assert(readFileSync(path.join(wfDir, "knowledge", "spec.md"), "utf8").includes("line two"), "write_file wrote content");

// edit_file string mode
await expectThrow(
  () => run("edit_file", { path: "workflows/demo/knowledge/spec.md", old_string: "line two", new_string: "line 2" }),
  "edit_file rejects an ambiguous old_string without replace_all",
);
const e1 = await run("edit_file", {
  path: "workflows/demo/knowledge/spec.md",
  old_string: "line two",
  new_string: "line 2",
  replace_all: true,
});
assert(e1.includes("2 replacements") && e1.includes("committed"), `edit_file replace_all auto-commits (${e1})`);
assert(readFileSync(path.join(wfDir, "knowledge", "spec.md"), "utf8").split("line 2").length - 1 === 2, "edit_file replaced every occurrence");
await expectThrow(() => run("edit_file", { path: "workflows/demo/knowledge/spec.md", old_string: "nope", new_string: "x" }), "edit_file rejects a missing old_string");

// edit_file line-range (offset) mode
const e2 = await run("edit_file", { path: "workflows/demo/knowledge/spec.md", offset: 2, limit: 1, new_string: "LINE TWO" });
assert(e2.includes("offset 2") && readFileSync(path.join(wfDir, "knowledge", "spec.md"), "utf8").includes("LINE TWO"), "edit_file offset/limit replaces the line range");

// bash writes inside a workflow dir + auto-commits
const b1 = await run("bash", { name: "demo", command: "echo 'from bash' > knowledge/note.md && git log --oneline -1" });
assert(b1.includes("auto-commit") && b1.includes("from bash") === false, "bash in workflow dir auto-commits the change");
assert(readFileSync(path.join(wfDir, "knowledge", "note.md"), "utf8").trim() === "from bash", "bash wrote the file");
assert(dirty() === "", "workflow tree is clean after bash write");

// bash runs at Omega root by default
const b2 = await run("bash", { command: "pwd" });
assert(b2.trim() === realpathSync(root), `bash defaults to the Omega root (${b2.trim()})`);

// Confinement: nothing escapes $OMEGA_ROOT
await expectThrow(() => run("read_file", { path: "/etc/hosts" }), "read_file refuses an absolute path outside the Omega root");
await expectThrow(() => run("read_file", { path: "../outside.txt" }), "read_file refuses .. traversal");
await expectThrow(() => run("write_file", { path: "../outside.txt", content: "nope" }), "write_file refuses .. traversal");
await expectThrow(() => run("write_file", { path: "/tmp/omega-escape-test.txt", content: "nope" }), "write_file refuses an absolute path outside the Omega root");
await expectThrow(() => run("bash", { name: "../x", command: "pwd" }), "bash refuses a workflow name with traversal");
const outside = path.join(tmp, "outside");
mkdirSync(outside, { recursive: true });
symlinkSync(outside, path.join(root, "link-out"));
await expectThrow(() => run("write_file", { path: "link-out/escape.txt", content: "nope" }), "write_file refuses a symlink escape");
await expectThrow(() => run("read_file", { path: "link-out/escape.txt" }), "read_file refuses a symlink escape");

// Editing a non-workflow file under the root is allowed and does not try to commit
const w2 = await run("write_file", { path: "notes/hello.txt", content: "hi\n" });
assert(!w2.includes("committed") && readFileSync(path.join(root, "notes", "hello.txt"), "utf8") === "hi\n", "write_file outside workflows writes without committing");

rmSync(tmp, { recursive: true, force: true });
console.log("\nALL HARNESS TOOL CHECKS PASSED");
