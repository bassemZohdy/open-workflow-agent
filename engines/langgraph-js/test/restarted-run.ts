import { WorkflowStore } from "../src/run-store.js";
import { executeLiteralWorkflow, WorkflowExecutionError } from "../src/workflow-execution.js";

/**
 * One process of a workflow in `proposed-restart-tests.test.ts`. With a workflow it starts a run,
 * and without one it continues what is unfinished. It writes a line of JSON for each model call and
 * for each outcome.
 */
const [, , file, workflow, input] = process.argv;
if (file !== undefined) {
  const say = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`);
  const model = { complete: async (prompt: unknown) => {
    const { ask } = prompt as { ask: string };
    say({ call: ask });
    return { answer: ask };
  } };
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
