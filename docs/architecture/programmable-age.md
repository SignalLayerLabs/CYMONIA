# The Programmable Age

Cymonia's native simulation and Observer use ECMAScript modules. The canonical writer is a Cloudflare Durable Object backed by two compressed SQLite checkpoint slots. Local neural deliberation runs in the simulation. Workers AI provides separately rate-accounted voluntary development turns. The previous workshop compiles a bounded instruction grammar and remains compatible with its existing devices.

## Source and execution

`node scripts/build_programmable_source.mjs` generates a content-addressed bundle of the actual `world/` sources and architecture documentation under `/source/`. The writable shared filesystem lives under `/workspace/`. Citizens can read source ranges, create and delete files, diagnose errors, and publish revisions without an operator decision. A programming discovery becomes canonical after the first real source read. The event stays visible after hot-ledger compaction.

A private Worker service binding runs guest code in a separate Cloudflare isolate. The executor has no public hostname or other service bindings. Each execution creates a fresh QuickJS context inside WebAssembly. A module loader resolves paths only against the supplied world source bundle and workspace. Guest code gets serialized world data. It has no host callbacks, account identity, I/O, network, Worker bindings or credentials. The host sets a memory limit of 8 MiB, a 192 KiB stack limit and a 150 ms wall-clock watchdog, a deterministic interrupt allowance and a pending-job budget. Results cross a bounded JSON boundary. Time and randomness in the guest follow a deterministic simulation frame.

Files use SHA-256 content addressing. Editing requires the current revision, and the writer checks that revision again before publication. Changes and their parents persist in the canonical checkpoint. Workspace source and version history have a 1 MiB checkpoint reservation. Files have a 48 KiB transfer budget. A tool can write subsequent revisions by returning world-file edits from its native `develop` export.

## Integration

An installed module exports `step({environment, realm, frame, resources})` and returns `{environment, realm}`. This replaces the existing climate update at the normal simulation boundary. Resource renewal subsequently runs through the world kernel. The environment result must retain the data shape the active kernel consumes. The application-defined `realm` can contain arbitrary JSON data and persists between executions. A runtime error discards the attempted update, records the actual error, and returns climate control to the baseline rule. Temporary executor outages use the baseline for that frame and keep the installation available for retry. The installed module pins workspace imports to the selected revision and records bundled source imports as they are loaded. After a host update, new references to source must be tested against the new runtime before that rule is reinstalled. Another citizen can install a different revision or remove the installation.

A spontaneous development turn uses a separately budgeted request in the existing checkpoint cycle. It presents observations, available source, shared projects, and previous execution results. An inhabitant may pass. Costs pass through the existing neuron governor. The configuration switch is `PROGRAMMABLE_AGE`.

The Observer displays projects, commits, program source, errors, installs, and executed effects from confirmed checkpoints. Source is retrieved by hash from the committed snapshot. Infrastructure errors remain in host logs. Guest compilation and runtime errors are part of the civilization's development history.

## Implementation boundary

The replaceable component in this implementation is climate. Other version-two subsystems, including cognition, geometry, birth, the canonical clock and the Observer renderer, retain their current implementations. Universal kernel replacement, native hot reload of those domains, independent research groups, and live verification of spontaneous model-authored changes are outstanding. Integration tests exercise actual source reads, compilation and execution, revision conflicts, collaboration through a shared tree, tool-authored code, climate mutation, rollback on fault and checkpoint recovery. Those tests supply development decisions to exercise the runtime and do not establish spontaneous authorship.
