# BeliefLoop — marketing brand kit

Use this folder for the **public landing page, GitHub README, hackfest deck and other promotional materials**. It documents the visual identity of the BeliefLoop website, not the application UI or architectural regulations. The product specification remains the authority for behavior and data contracts; these diagrams are illustrative.

Source: [BeliefLoop landing page](https://context-radar-lab.naturaltruffle9.chatgpt.site), website v14 visual foundation; architecture diagram updated for product design v0.4 and later for Alerts and Conversation.

## Ready-to-use SVGs

| File | Content | Provenance |
| --- | --- | --- |
| [logo.svg](logo.svg) | Double-orbit symbol | Original website logo, unchanged |
| [wordmark.svg](wordmark.svg) | Logo + BeliefLoop wordmark, light background | Derived from the actual website header |
| [wordmark-dark.svg](wordmark-dark.svg) | Wordmark for dark backgrounds | Adaptation |
| [gap.svg](gap.svg) | Dependent service paths, a shared contract, observations, open discrepancy | Static vector adaptation of homepage HTML/SVG |
| [belief-space.svg](belief-space.svg) | Isometric cognitive atoms, links, kinds and lifecycle states | Original SVG geometry; CSS styles embedded and labels localized |
| [reasoning.svg](reasoning.svg) | Observed beliefs + asserted contract → open inference | Static vector adaptation of homepage HTML/SVG |
| [dual-orbit.svg](dual-orbit.svg) | Observation and belief learning loops, comparison, human feedback | Original SVG geometry; CSS styles embedded, labels localized and representative particles |
| [architecture.svg](architecture.svg) | Belief Space-centered architecture; inputs above, projections and roles below, symmetric mutation paths | v0.4 logical architecture, atomic admission and unified read; includes Alerts with an independent Conversation, optional Skeptic → Alerts and Distiller → Briefs |
| [belief-space-zh.svg](belief-space-zh.svg), [dual-orbit-zh.svg](dual-orbit-zh.svg) | Chinese source-label variants | Original geometry with embedded styles |

SVGs are self-contained, editable vector files with no required JavaScript, fonts, remote resources or screenshots. The website's interactions and animations are intentionally not reproduced in GitHub images. The diagrams have light backgrounds, so they remain legible in either GitHub theme.

## Examples for the root README

Choose a few diagrams that explain the product rather than repeating the entire landing page.

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/wordmark-dark.svg">
  <img alt="BeliefLoop" src="./assets/brand/wordmark.svg" width="240">
</picture>
```

```markdown
![Two continuous cognitive loops with comparison and feedback](assets/brand/dual-orbit.svg)

![Connected beliefs in Belief Space](assets/brand/belief-space.svg)
```

Use relative paths; do not hotlink the site or take screenshots. Individual SVGs can be opened directly in a browser or edited with standard vector tools.

## Palette

See [palette.css](palette.css) for reusable tokens extracted from the website.

| Token | Hex | Visual purpose |
| --- | --- | --- |
| Canvas | `#f8fafc` | Cool off-white background |
| Paper | `#ffffff` | Cards, light surfaces |
| Ink | `#17243a` | Headlines, primary text |
| Muted | `#64748b` | Supporting copy |
| Line | `#dce3ec` | Hairline borders, guides |
| Blue | `#4f79bc` | Observation, read paths |
| Purple | `#8a67c3` | Belief learning, assertions, write paths |
| Pale purple | `#f3effb` | Soft cognitive surfaces |
| Amber | `#b27520` | Potential difference, question; not an error verdict |
| Green | `#407d70` / `#6fae9e` | Inference accents; also used for confirmation and formation in website visuals |
| Gray | `#818b9d` | Retired/historical atoms |

The original logo uses `#638bc7`, `#9675c9` and `#8562b8`. Keep these colors on the mark. The Belief portion of the wordmark is navy on light surfaces and the Loop portion is purple.

## Marketing visual rules

- **Quiet, precise, technical.** Use a predominantly light cool-neutral canvas, thin strokes, generous whitespace, restrained blue and purple accents. Subtle dotted guides and soft gradients can suggest a cognitive space. Avoid neon, heavy gradients, saturated dashboard chrome or an overabundance of cards.
- **Prefer one visual explanation per section.** Large legible diagrams, a short heading and a brief caption are better than many explanatory paragraphs. Give graphics enough breathing room; avoid decorative badges and filler copy.
- **Visual grammar:** isometric cubes = Beliefs; links connect related Beliefs; blue = observation, purple = learned/asserted world, green = inferred belief, muted gray = retired. Open beliefs can use an outlined or dashed cube. On the dual orbit, the two complete loops move forward; the independent comparison and human feedback channels connect them.
- **Show evidence, not a predetermined answer.** Depict CE/EE observations, the relevant shared contract and a tentative discrepancy. Do not represent an unobserved field as a verified missing field. Use a question, not a bug verdict.
- **Modular architecture visuals:** distinguish Provider/Interpreter (external signal → candidates), Investigator (beliefs → findings/questions) and Dream (memory maintenance). Center Belief Space visually, then show Memory Projections and Cognitive Interface before Investigator, Dream, optional Skeptic and optional Distiller. Skeptic shares the Alert path with Investigator. Label model names as replaceable examples. Briefs are read-only context. Preserve the one canonical write path and feedback as a signal through its Provider. Show swappable implementations as choices, not separate canonical stores. Do not portray illustrative implementation examples as shipped functionality.
- **Typography:** Inter or a native sans-serif fallback, compact bold headings, muted secondary text; monospaced labels for code, IDs and field names. Maintain sufficient contrast and do not rely on color alone for meaning.
- **Logo usage:** preserve the double orbit, diameter relationship, diamond, and aspect ratio. Allow surrounding whitespace; do not recolor the mark, stretch, or add an enclosing badge.

These are marketing presentation rules, not product requirements or a mandate for frontend implementation.
