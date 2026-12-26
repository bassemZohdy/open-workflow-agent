import { writeSync } from "node:fs";

import { Journal, WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

/**
 * One process of a workflow in `proposed-restart-tests.test.ts`. With a workflow it starts a run,
 * and without one it continues what is unfinished. With `stop` it stands still
 * when it has stored how a fork ends. It writes a line of JSON for each model call and
 * for each outcome.
 */
const [, , file, workflow, input, stop] = process.argv;
if (file !== undefined) {
  const say = (line: object) => writeSync(1, `${JSON.stringify(line)}\n`);
  const model = { complete: async (prompt: unknown) => {
    const { ask, hold } = prompt as { ask: string; hold?: boolean };
    say({ call: ask });
    if (hold) await new Promise(() => {});
    return { answer: ask };
  } };
  if (stop !== undefined) {
    const { decide } = Journal.prototype;
    Journal.prototype.decide = function (...values) {
      decide.apply(this, values);
      say({ decided: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    };
  }
  const store = new WorkflowStore(file);
  const runs = workflow === undefined ? store.unfinished() : [{ run: "run", workflow, input: JSON.parse(input) }];
  for (const { run, workflow: source, input: value } of runs) {
    say(await executeLiteralWorkflow(source, value, { model, storage: { store, run } }).then(({ output }) => ({ output }), (error: unknown) => {
      if (!(error instanceof WorkflowExecutionError)) throw error;
      return { error: error.asDict() };
    }));
  }
  store.close();
}
