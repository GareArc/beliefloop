# Publishing defaults

Fixed inputs for the [shared integration proof](../../docs/modules.md#shared-integration-proof). Every product, file and person here is invented.

- `inputs/` is what the system may see. `manifest.json` describes each capture and the `.txt` files are its exact bytes. `reply.txt` is the person's answer, submitted to whichever Review the run actually opens.
- `expectations.json` is for the evaluator only. Never put it, its case names or its wording in a prompt, a Source, a Belief or a trace.

Each case admits and investigates its `known` captures in order. If `after_reply` is true it then submits the reply to the Review that those investigations opened. Last, it admits and investigates `incoming`. `unknown` means the run reports the missing coverage and claims no difference. `held-out-before` and `held-out-after` must run with the same input, prompt, tools, model and settings, so that only the reply differs.

Load inputs with `loadInputs` from [scenario.ts](../scenario.ts). Only an evaluator may call `loadExpectations` from [expectations.ts](../expectations.ts).

These files hold no results and no simulated judgments.
