# Extensions of tasks

`use.extensions` of Open Workflow 1.0.3 runs tasks before or after other tasks of a workflow, for example to log calls or to
answer them with a stored result. ADK, LangGraph Python and the JavaScript engine component support it. These
extensions are part of the language. They have nothing to do with the native engine extensions that
`document.metadata.owa.nativeExtensions` declares.

```yaml
use:
  extensions:
    - mock:
        extend: call
        when: $task.definition.with.endpoint == "https://pay.example.com/orders"
        before:
          - answer:
              set: { status: paid }
              then: exit
do:
  - pay:
      call: http
      with: { method: post, endpoint: https://pay.example.com/orders }
```

Here `pay` sends nothing, and its result is `{status: paid}`.

## Which tasks are extended

`extend` names a type of task, or `all`. `composite` means `do` and `fork`. All tasks of the workflow count, also nested
ones and those in `use.functions`. These do not:

- The tasks of the extension itself, and the functions that they call. So an extension never extends itself.
- The content of a catalog function. Only the task that calls it is extended.
- The tasks of another workflow that is started with `run`. That workflow has extensions of its own.
- A task that is skipped because of its `if`.

`when` is an expression, with or without `${ }`. Its input is that of the task, after `input.from`, and `$task` is the
task with the fields of its definition, so `$task.call` and `$task.definition.call` both work. Without `when` the
extension always applies. If the expression fails, the task fails.

## What the tasks of an extension see and change

| | `before` | `after` |
| --- | --- | --- |
| Input | The input of the task, after `input.from`. | The output of the task, after `output.as`. |
| When | Before the task. | After the task has succeeded and exported. A task that failed has no `after`. |
| Result | Dropped. The task keeps its input. | Dropped. The task keeps its output. |
| `then: exit` | The task does not run, and neither does `after`. The result so far is the result of the task. Its `output`, `export` and `then` still apply. | The rest of `after` is left out. |
| `then: end` | The workflow ends with the result so far. | The same. |
| Failure | The task fails and can be caught by a `try` around it. | The same. |

To pass something on, a task of an extension exports it to `$context`. In `before` and `after`, `$task` is the extended task too.
Loop variables are not available in extensions.

The `timeout` of a task covers its `before`, but not its `after`. The timeout of the workflow covers both.

Each task of an extension is a normal task with its own events, retries and checkpoints, and a restart does not repeat a
finished one. Its place is the one of the extended task, such as `/do/0/pay/before/0/answer`. Errors before the run name the place
in the source, `/use/extensions/0/mock/before/0/answer`.

## Two extensions of the same task

The specification does not say in which order two extensions of the same task run. A workflow in which two
extensions can match the same type of task is therefore refused before the run with `unsupported_workflow_feature`, even if their
conditions exclude each other. Two extensions of different types are fine.

## Limits on LangGraph

A workflow with `use.extensions` cannot require the native extensions `langgraph.channels`, `langgraph.send` or
`langgraph.state.update`, `replay` or `branch`. They were verified only for workflows without tasks before or after others, so the
engine refuses the combination. The [native streams](native-streams.md) report the tasks of an extension, except
`langgraph.streams.subgraphs`, which does not support them.

## What the specification leaves open

The [reference](https://github.com/open-workflow-specification/specification/blob/v1.0.3/dsl-reference.md#extension) describes
`before`, `after` and `when` in a sentence each. The examples of the specification show `then: exit` as the way to
replace a task. Where they say nothing, the rules above are choices of this runtime: what happens to the results, the failure rule
of `after`, the scope of timeouts and the refusal of two extensions.
