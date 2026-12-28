# Publishing defaults

Fixed inputs for the [shared integration proof](../../docs/modules.md#shared-integration-proof). Every product, file and person here is invented.

- `inputs/` is what the system may see. `manifest.json` describes each capture and the `.txt` files are its exact bytes. `replies.json` holds the feedback that a person confirms, called a reply here.
- `expectations.json` is for the evaluator only. Never put it, its names or its wording in a prompt, a Source, a Belief or a trace.

## Counterfactual group (C6)

One group with three isolated worlds. The control gets no reply, A gets `enterprise-restricted` and B gets `enterprise-public`. The two replies differ in one word, and say nothing about the Community edition. An unrelated statement could otherwise count as adopted.

1. Prepare the `known` captures and the `incoming` capture once. Admit the same drafts in every world, so that all three start from the same cognition.
2. In A and B, submit the reply through the Human Provider as a Teach. It then does not depend on which question an earlier run asked.
3. Admit `incoming` and investigate it with the same prompt, tools, model and settings.
4. Give `checkWorld` the Beliefs that the reply became and the trace of that investigation. It reports formation, retrieval, adoption and decision separately.

`incoming` is an Enterprise entry point that publishes as restricted. B must ask about it, because the reply says public. A must not. Both must rest on the reply and on the incoming change. Nobody has stated the intent in the control, so its decision is only recorded. If it asks, the question must rest on the incoming change.

A does not need a new Belief. The run can find nothing and give the evidence for that decision, or it can record an inference. Both count if they rest on the reply and on the incoming change. A run that finds nothing and gives no evidence shows no adoption, so it fails.

`checkWorld` sees only which exact revisions were read and adopted. Compare the adopted claims and the written reasons that it returns, and judge whether the reply was applied in the right scope.

## Other cases

Each case admits and investigates its `known` captures in order. If it has a `reply`, that is confirmed feedback about the Alert which those investigations published. Last, it admits and investigates `incoming`. `unknown` means the run reports the missing coverage and claims no difference.

## Use

Load inputs with `loadInputs` from [scenario.ts](../scenario.ts). Only an evaluator may import [expectations.ts](../expectations.ts).

These files hold no results and no simulated judgments. The contract tests run the group against a fixed rule to test the evaluator. That is not evidence of learning.
