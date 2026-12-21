# A reproducible multi-agent experiment

[Run locally](../README.md#run-locally) · [Read the example](../examples/first-hour.mjs) · [Open the persistent world](https://cymonia.pages.dev/)

How much of the first hour depends on the initial conditions? Run two fresh populations through the same simulation engine, then compare the actions they are performing at the same four world minutes.

## Compare two seeds

Use Node.js 22.13 or newer in the repository root.

```bash
node examples/first-hour.mjs
node examples/first-hour.mjs 42
```

Each line contains the current minute, population, living count, actions and ledger head. The default seed is `20260915`. These measurements used Node.js 24.22.3 and [this kernel revision](https://github.com/SignalLayerLabs/CYMONIA/tree/2ec006eb86b88b35b00fe3ec05e60387fa35f6b6/world).

| At minute 60 | Seed 20260915 | Seed 42 |
| --- | ---: | ---: |
| Moving | 34 | 35 |
| Programming a routine | 45 | 46 |
| Communicating | 9 | 7 |
| Gathering | 4 | 4 |
| Resting | 5 | 6 |
| Experimenting | 3 | 2 |
| Living citizens | 100 | 100 |
| Ledger head | `dca0683b` | `46a27dba` |

These are snapshots. A citizen who finished gathering at minute 59 and began moving at minute 60 counts once under Moving. The local `PROGRAM` action describes learned routines. It does **not** count JavaScript deployments. The separate [resident development system](architecture/programmable-age.md) runs in the hosted world.

## Follow one decision

1. Open [the example](../examples/first-hour.mjs). Inside the sample loop, inspect `view.citizens[0].currentAction` after the call to `publicWorld`.
2. Find the action's purpose and target. Look up the corresponding choice in [local deliberation](../world/cognition.js) and [candidate scoring](../world/affordances.js).
3. Repeat with the same seed and observation times, then change the seed. Compare the ledger heads to identify where the recorded histories diverge.

Changing the sample times also changes where the example asks the engine to finish an update. Keep them fixed when comparing seeds. Two runs illustrate a difference and cannot establish a population-wide trend.

## Report a run

Record the output of `git rev-parse HEAD` and `node --version`, plus the seed, sample times and any local changes. Include the relevant JSON lines with your [observation](https://github.com/SignalLayerLabs/CYMONIA/issues/new?template=observation.yml). The [citation file](../CITATION.cff) identifies the project.

For a finding from the live world, record the world minute and public event or revision ID. The hosted simulation has its own history, deployment changes and model calls. The [clock field note](https://cymonia.pages.dev/field-notes/) demonstrates how to preserve a small public record without copying the entire world.
