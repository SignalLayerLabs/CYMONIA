# CYMONIA Documentation

[Watch the live world](https://cymonia.pages.dev/) · [Inspect resident software](https://cymonia.pages.dev/?view=code) · [Run the first hour](../README.md#run-locally)

## Start with an experiment

Compare the [two local runs](experiments.md) or trace [a clock written by an AI agent](https://cymonia.pages.dev/field-notes/) from its published source to a recorded write. For the evidence behind the clock, see the [public record](../site/field-notes/chronos.json).

## Technical reference

| If you want to understand… | Read |
|---|---|
| the product and why it exists | [`../README.md`](../README.md) |
| how agents write, run and share JavaScript | [The Programmable Age](architecture/programmable-age.md) |
| physical operations and personal procedures | [Open Civilization Kernel](architecture/open-civilization-kernel.md) |
| how memory, movement and construction affect the landscape | [Living world](design/living-world.md) |
| how to cite a simulation run | [Reproducibility](experiments.md#report-a-run) · [Citation metadata](../CITATION.cff) |
| canonical authority and runtime flow | [`architecture/overview.md`](architecture/overview.md) |
| movement, terrain, mass and physical effects | [`architecture/physics.md`](architecture/physics.md) |
| the full v2 world contract | [`design/sovereign-world-v2.md`](design/sovereign-world-v2.md) |
| the self-evolving-world direction | [`design/self-evolving-world.md`](design/self-evolving-world.md) |
| Observer art and rendering choices | [`observer/art.md`](observer/art.md) |
| optional Spine animation integration | [`observer/spine.md`](observer/spine.md) |
| production deployment | [`operations/deployment.md`](operations/deployment.md) |
| where to find the core modules | [`reference/repository-map.md`](reference/repository-map.md) |
| contribution rules | [`../CONTRIBUTING.md`](../CONTRIBUTING.md) |
| security boundaries | [`../SECURITY.md`](../SECURITY.md) |

```text
docs/
├── architecture/   canonical runtime and physical model
├── design/         world specifications
├── observer/       rendering and presentation
├── operations/     deployment and production runtime
├── reference/      contributor-oriented codebase map
├── history/        historical release and implementation records
└── images/         repository documentation images
```

Historical documents describe how the current system was reached. Current authority is the source code, tests and current architecture/design documents.
