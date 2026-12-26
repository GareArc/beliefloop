# 48-hour MVP integration

[Roadmap #20](https://github.com/GareArc/beliefloop/issues/20) · [Workspace #37](https://github.com/GareArc/beliefloop/issues/37) · [Follow-ups #69](https://github.com/GareArc/beliefloop/issues/69)

**After the sprint:** [Product Foundation #84](https://github.com/GareArc/beliefloop/issues/84) replaced the preset people of a live server by accounts with a Google sign-in, and added the setup, the status and archiving ([evidence](acceptance.md#product-foundation), [deployment](deployment.md)). The simulated people remain for fixtures, tests and the replay.

Start the clock when the Coordinator starts. Deliver one runnable workspace where a teammate can inspect a finding, resolve it and verify that a later decision used that exact conclusion. Keep the event-driven runtime. The sprint changes delivery order and MVP scope. It makes no claim about which PRs have landed.

## One parallel build, one integration pass

Start all lanes together. The Coordinator publishes the common SHA and HTTP examples in the first two hours while owners work against local fixtures. Integrate continuously. By hour 24 run the real HTTP path with the frontend. Use hours 24–42 for the four scenarios, real inputs and fixes. Freeze features for the last six hours. Record actual times, deviations and unresolved gaps.

| Owner | Work and interface |
| --- | --- |
| Coordinator | Check #65 → #66 → #67 → #68 ancestry and #56 separately. Use a temporary integration branch from the combined head with latest main and reconcile conflicts. Own shared contracts, root composition, migration order, HTTP registration, demo identities, client examples and the final build. Check #32 and #58 evidence. |
| Runtime and review | Finish #33, #35, #59, #60 on the stack. Supply a private comparison read for one Skeptic review. Test the web/mobile development example and a comment-only claim. Keep current Seed budgets, inference triggers and independent proposals. |
| A • Workspace | #37 session, preset directory, feed, personal read state, inspect, comment, cite, resolve and processing. Use D for Topic filtering. Expose a findings search adapter to B. |
| B • Evidence | #37 knowledge, exact source fragments, judgment detail, reuse, activity and global search. Consume public reads from A, C, D and Dream. No cross-module table access. |
| C • Intake | #37 and #60 built-in sources, capabilities, collection and document versions. Supply source history to B and guidance handoff to Dream. |
| D • Topics | #61 bounded search, suggestions, normalized identity, promotion, pins and counts. Bind IDs through #33 at publication. Give A and B query ports. |
| E • Dream | #36 random and guidance maintenance through Lifecycle. Read admitted refs from C. Expose real outcomes for B and the recovery evaluation. |
| F • Verification | #34 and #38 isolated evaluation, development corpus, diagnostics and reproducible demo. Prepare now, run the locked test only against a coherent build. |
| Frontend | Integrate #56 with #37 examples in parallel. Agree a single owner for web files with the frontend team. Verify each screen against live HTTP by the integration pass. |

One writer per shared file. Each lane uses its own branch and isolated data. Route changes to shared files through the Coordinator. Publish port signatures and fixtures immediately, then switch the same adapters to real services. Keep feature branches reviewable. Do not merge to main or close a gate on the strength of a fixture.

## Integration contract

The Coordinator records routes, request and response examples and errors in #37 or a linked PR. Agree IDs and exact revision locators, UTC times, pagination, totals, nullable values, viewer identity, conflict refresh and processing states. Mark fixture, live and replay modes. Keep credentials server-side. Refresh over HTTP and refetch on focus or writes. Preserve private candidates across every public surface, including counts and search.

Use the [prototype](https://open-design.app/artifact/c5fbd56e-5a71-48fa-8ae6-909e5f02e3b1/aa67869e-470c-4845-820f-f7ca1a4651c8) snapshot `fhrsosqpczcmkh4tvwk261i0`. Keep the existing layout. Apply the detailed screen checks in #37 and [interaction rules](interaction.md).

## Acceptance on one integrated SHA

1. **Bootstrap.** Preview and admit a team document. Sync an authorized merged-main PR. Verify exact snapshots, repeat delivery, status and linked Beliefs.
2. **Inspect.** Open a priority finding and an ordinary one. Follow each adopted branch to its source fragment. Check two viewers, Topic promotion and pins, filters, search and activity. Explain partial and unavailable evidence.
3. **Learn.** Discuss as two people, resolve once, verify immutable history and visible processing, then show the exact assertion adopted on a later change. Run [Gate 3](https://github.com/GareArc/beliefloop/issues/34) separately with frozen inputs and real models. Preserve every control result.
4. **Maintain.** Run a bounded random pass and a guidance update. Show a supported retirement, preserved scope, old references, current retrieval and reuse after restart. Exercise lag, competing writes and interrupted publication.

Map C1–C16 to commands, sanitized evidence, results and limitations. Include a clean start, demo reset on isolated data and a model-off replay. Report model-specific usage and unknowns. Keep demo data separate from the locked worlds. Record blocked tests as pending. A demo can run while acceptance is pending. #39 requires #34 evidence and explicit review.
