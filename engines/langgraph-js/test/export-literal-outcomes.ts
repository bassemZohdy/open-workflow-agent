/** Development-only native outcome capture; no public engine or plan API. */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const fixtures = ["tests/fixtures/javascript-literal-execution.json", "tests/fixtures/javascript-literal-faults.json"];
const schema = "resources/open-workflow/1.0.3/workflow.yaml";
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

async function main() {
  const { values } = parseArgs({ options: { "source-commit": { type: "string" }, output: { type: "string" } }, strict: true });
  if (values["source-commit"] === undefined || !/^[0-9a-f]{40}$/.test(values["source-commit"]) || values.output === undefined) throw new Error("invalid capture selection");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ["PATH", "SYSTEMROOT", "WINDIR"].includes(key.toUpperCase())));
  const actual = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, env, encoding: "utf8", timeout: 5000, maxBuffer: 1024, stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (actual !== values["source-commit"]) throw new Error("capture source differs from checkout");
  execFileSync("git", ["-c", "core.autocrlf=true", "diff", "--quiet", "HEAD", "--"], { cwd: root, env, encoding: "utf8", timeout: 5000, maxBuffer: 4096, stdio: ["ignore", "pipe", "ignore"] });
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "--", "ci", "core", "engines", "resources", "runtime-catalog", "tests", ".github"], { cwd: root, env, encoding: "utf8", timeout: 5000, maxBuffer: 4096, stdio: ["ignore", "pipe", "ignore"] });
  if (untracked !== "") throw new Error("capture has untracked runtime or evidence inputs");
  const hashes: Record<string, string> = {};
  const records: Record<string, unknown>[] = [];
  for (const [index, filename] of fixtures.entries()) {
    const bytes = await readFile(resolve(root, filename));
    hashes[filename] = hash(bytes);
    const cases = JSON.parse(bytes.toString("utf8")) as { id: string; workflow?: object; tasks: unknown[]; input?: unknown }[];
    for (const fixture of cases) {
      const source = JSON.stringify({ document: { dsl: "1.0.3", namespace: "tests", name: fixture.id, version: "1.0.0" }, do: fixture.tasks, ...fixture.workflow });
      try {
        const result = await executeLiteralWorkflow(source, index === 0 ? fixture.input : { private: "not-error-data" });
        records.push({ id: fixture.id, status: result.status, output: result.output });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionError)) throw new Error("native literal capture failed");
        records.push({ id: fixture.id, status: "faulted", error: error.asDict() });
      }
    }
  }
  const sdk = JSON.parse(await readFile(new URL("../../node_modules/@langchain/langgraph/package.json", import.meta.url), "utf8")) as { version: string };
  const report = {
    format: "owa/literal-outcomes/v1", source_commit: values["source-commit"],
    engine: "langgraph-js", sdk_version: sdk.version, runtime_version: process.versions.node,
    native: true, fixture_sha256: hashes, schema_sha256: hash(await readFile(resolve(root, schema))),
    records: records.sort((left, right) => String(left.id) < String(right.id) ? -1 : String(left.id) > String(right.id) ? 1 : 0),
  };
  const payload = JSON.stringify(report, null, 2) + "\n";
  if (Buffer.byteLength(payload, "utf8") > 4_194_304) throw new Error("native literal capture exceeded its bound");
  await mkdir(dirname(values.output), { recursive: true });
  await writeFile(values.output, payload, "utf8");
}

main().catch(() => { process.stderr.write("literal outcome evidence rejected\n"); process.exitCode = 2; });
