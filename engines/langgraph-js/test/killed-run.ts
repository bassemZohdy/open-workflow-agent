import { executeLiteralWorkflow } from "../src/workflow-execution.js";
import { WorkflowStore } from "../src/run-store.js";

/** A process of its own for `run-store.test.ts`, which kills it. It says when its model has been called. */
const [, , file, workflow] = process.argv;
if (file !== undefined) {
  const model = { complete: async () => {
    process.stdout.write("called\n");
    return "answer";
  } };
  await executeLiteralWorkflow(workflow, {}, { model, storage: { store: new WorkflowStore(file), run: "killed" } });
}
