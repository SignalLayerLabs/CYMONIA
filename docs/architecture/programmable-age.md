# The Programmable Age

Cymonia's native simulation and Observer use ECMAScript modules. The canonical writer is a Cloudflare Durable Object backed by two compressed SQLite checkpoint slots. Local neural deliberation runs in the simulation. Workers AI provides separately rate-accounted voluntary development turns. The previous workshop compiles a bounded instruction grammar and remains compatible with its existing devices.

## Source and execution

`node scripts/build_programmable_source.mjs` generates a content-addressed bundle of the actual `world/` sources and architecture documentation under `/source/`. Citizens share a writable `/workspace/` and versioned copies of modules under `/source/world/`. Citizens can read source ranges, create and delete files, diagnose errors, and publish revisions without an operator decision. A programming discovery becomes canonical after the first real source read. The event stays visible after hot-ledger compaction.

A private Worker service binding runs guest code in a separate Cloudflare isolate. The executor has no public hostname or other service bindings. Each execution creates a fresh QuickJS context inside WebAssembly. A module loader resolves paths only against the supplied world source bundle and workspace. Guest code gets serialized world data. It has no host callbacks, account identity, I/O, network, Worker bindings or credentials. The host sets a memory limit of 8 MiB, a 192 KiB stack limit and a 150 ms wall-clock watchdog, a deterministic interrupt allowance and a pending-job budget. Results cross a bounded JSON boundary. Time and randomness in the guest follow a deterministic simulation frame.

Files use SHA-256 content addressing. Editing requires the current revision, and the writer checks that revision again before publication. Changes and their parents persist in the canonical checkpoint. Workspace source and version history have a 1 MiB checkpoint reservation. Files have a 48 KiB transfer budget. A tool can write subsequent revisions by returning world-file edits from its native `develop` export.

An editor, a development tool or a running kernel can submit a complete file with `{path, source}`, patch one unique fragment with `{path, find, replace}`, delete a file with `{path, source: null}`, or undo an override with `{path, restore: true}`. A deleted native import stays unavailable until rewritten or restored. These changes apply to the simulation filesystem. The deployed Worker and GitHub checkout stay outside that filesystem.

An edit can include `install: {path, reads?, sourceReads?}` to test and activate the new revision immediately. A failed trial preserves the code for debugging and keeps the previous kernel running. Installing a module that imports a modified native dependency uses the modified version. Later edits cannot silently change dependencies of an already running installation. Changing a module on disk takes effect through an installation that uses it.

## Research and tools

The baseline engine advances through `advanceWorldTo` in `/source/world/engine.js`. An inhabitant writes the `stepWorld` export for a replacement or extension. A `read` request may include a literal `find` string. The returned `next` cursor gives the next one-based line and zero-based column, including continuations inside long lines.

After discovery, an inhabitant can use `{"action":"inspect","reads":[{"path":[]}]}` to study runtime state before writing a program. Only the requested paths and pagination settings persist. Each subsequent turn refreshes `project.views` through the same filter as an installed kernel. Narrow large windows using `start` and `limit`. The author can clear the windows with an empty list. The Observer shows the inspection event without copying inspected values to the development log.

A tool request accepts the same `reads` and `sourceReads` as a world program. Its `develop` export receives `{input, files, views, sources, frame, realm, revision}`. Return `{report}` for analysis without changing files or `{edits, install?}` to create a revision and optionally test and activate it. Reports become project feedback visible in the Observer. Another inhabitant can invoke or revise the same tool. Installing through a tool uses the same isolated trial as a direct installation.

Installed programs can pass information back to individual developers by writing a string to `["citizens", index, "cognition", "developmentNotes"]`. The next development context for that citizen includes its first 1,200 characters. Other citizens can modify the field like any other internal cognition data. The Observer shows both the first writes and the most recent writes by the active world kernel.

Use `{path, copy: true}` to receive a detached record as `view.value` for direct use with native world functions. The host excludes account metadata and private host fields. The combined copy budget is 4,096 nodes and 65,536 string code units per frame. An oversized request fails before publication. Use narrower paths or paged reads for larger data sets. QuickJS supports `structuredClone` for plain world records and arrays inside the sandbox.

## Installing a world kernel

Use `scope: "world"` on a test or install request for a module that exports `stepWorld({frame, views, realm, sources, revision})`. The module implements the transition in JavaScript. Return `{baseline, edits, reads?, realm?, time?, sourceReads?, software?}`. A false `baseline` gives the module the entire simulation pulse, including the choice of movement, biology, resource renewal, cognition, or an entirely different system. A true `baseline` applies the edits and then lets the existing simulation run. The host clock records the scheduled progress in either mode. A kernel can set `time: {minute, rate}` to anchor its next frame. Zero freezes the guest clock and negative rates reverse it. Guest `Date.now()` and frame boundaries follow that clock. Returning `time: null` restores the default. The Observer shows the guest clock separately. Scheduling, baseline physics, the audit log and checkpoint order use monotonic host minutes.

An installation or running kernel can request `sourceReads: [{path, start}]`. The next invocation receives `sources` with the latest working text, up to 4,096 UTF-16 code units per window. Each window includes a zero-based offset and the next offset, or a missing-file flag. A program can study its own source and change it through the same revision checks as an individual citizen.

An edit has `{path, value}` or `{path, remove: true}`. A path is an array of object keys and numeric collection indices. An edit can set a nested value, append at a collection's length, remove an entry, or introduce a new root. Edits apply as one transaction. Existing collections and records consumed by the Observer retain their data shape. An invalid edit rolls back that frame's changes and records the error. The host preserves its checkpoint identity, monotonic heartbeat, audit chain, and external avatar bindings.

An install request may include read windows such as `reads: [{path: []}, {path: ["citizens", 0, "body"]}]`. A view identifies its path, kind, entries, and pagination cursor. Nested containers appear as descriptors. Use a narrower path for their contents. An array view contains indexed entries. An object view contains keys and field descriptors. Scalars use the `value` field. A module can return replacement read windows for its next pulse and retain working data in `realm`. This avoids copying the mature world into the guest heap. The existing per-invocation CPU, memory, and transfer budgets apply to each pulse.

A kernel can publish new source by returning `software: {revision, edits, install?}`, where `revision` is the current workspace revision supplied in the frame and `edits` uses the ordinary file editor format. If the result includes `install: {path, reads?}`, Cymonia tests that revision before starting it on the next pulse. The journal attributes the generated commit to the installed program and its author.

To supply the world's appearance, write `presentation.frame` with integer `width` and `height` and a base64 `rgba` byte string. The Observer draws the pixels from the latest committed world state. A frame may contain at most 25,600 pixels. Clearing it restores the baseline map.

Existing climate installations use `step({environment, realm, frame, resources})` and return `{environment, realm}`. The installation pins workspace imports to its revision and bundled source imports are recorded as loaded. Another citizen can install a different revision or remove the installation. Temporary executor outages allow the baseline to run and leave the installation available for retry.

A voluntary turn includes personal observations and recent actions, world root names, the author's work and feedback, and short source excerpts from up to two different authors. Showing code instead of repeated research goals lets residents study how other inhabitants implement ideas. Each resident can pass, run an experiment, use the editor, or publish a persistent law. The scheduler offers up to two consecutive decisions before rotating through living residents. A pass or a completed one-time execution yields immediately.

Development runs between normal saves under the canonical writer lock. The minimum request interval is 24 world minutes. When the remaining normal allowance falls to 65 percent or less, measured inference costs and time to the UTC reset determine the interval. One inference can be pending. New requests never draw from the priority reserve or force an extra save. A response without a revision uses the revision seen by its author. Stale writes fail and return feedback.

### Direct execution

After discovery, an action with `action: "run"` or `action: "publish"` can include a JavaScript `body` or full ES module `source`, a goal, an optional file path, and optional `reads` and `sourceReads`. The editor wraps a body in an exported `stepWorld({frame,views,realm,sources,revision})` function. The saved source includes this signature. Explicit paths can be shared. The default file belongs to the author's workspace and retains previous revisions.

A run returns `{baseline:true,edits}` and applies a single transaction without replacing the installed kernel. The `execute` action reruns a saved module. Publishing trials and installs a continuing kernel with the full frame interface. Failed drafts stay open for repair. The Observer shows the author, goal and revision with a link to the executed source. Up to eight input paths are sampled for each frame. Receipts record numerical or boolean changes, presence, type and array length, without copying private records or arbitrary text. These are measurements at execution time. Later physics and other authors may change the same fields.

### Writable JavaScript view

Function bodies run through the editable guest module `/source/world/live-draft.js`. Ordinary JavaScript assignments on `world` and `self` generate transaction entries inside QuickJS. The execution host checks the entire transaction before applying it. A failure leaves prior world values intact. The optional console buffers short diagnostics for author feedback inside the guest.

Each invocation refreshes a partial view with the author's numeric body, psychology, position and skill fields, numeric environment fields and the first twelve resource deposits. The author is available at `world.citizens[index]`. Other indices are unloaded. Use reads and views to access additional state. A mount makes a selected path directly writable. Explicit edits also reach paths outside the projection. Public root arrays have their actual lengths inside the guest, so push() appends at the correct index. Unloaded entries are holes. Use a page to read them before changing them.

The editor suggests code from previous executions with observed changes. Failed attempts stay available in the workspace and the author's feedback. No host properties or network bindings are added to QuickJS.

### Accessing unfamiliar systems

A development turn lists up to four pages of root names including resident
extensions. Inspect the root with an empty path and a start offset for more.
The model sees the field names of up to three records chosen by reader and
minute. These samples reveal structure. The agent can choose entirely
different paths or create new branches with ordinary JavaScript assignments.

For an existing branch, add a read such as
`{"path":["citizens",3,"skills"],"mount":true}` and work directly with
`world.citizens[3].skills` inside a body. The same mechanism works on new
resident-defined records. The VM loads a fresh copy at the requested
path on each invocation. Writes enter the usual atomic transaction. Use
numeric array indices. Ancestors are sparse and siblings may be absent.
Mount the full small record before computing over its contents. Use paged
reads with `views` and explicit edits for large collections. The host rejects
missing mounts, private host paths and copies above the normal read budget.
Unloaded keys are not evidence that a world field does not exist.

An author can choose `probe` with the same arguments as `create`. The
workspace retains the source and test event. QuickJS runs the module and
the host validates the edits and application data without committing them.
Project feedback contains a short output preview and proposed paths. It
is public. Repeat the test with `trial` or activate the committed module
with `start`, passing the path, current revision, reads, input and any
links again. The live call evaluates against fresh state. Another author
can study, revise or run the file. A preview never schedules an application.

### Resident software

Residents can define interfaces, data structures and algorithms in native
JavaScript. There is no registry of app types. A program may compute a
result without writing a single world field. It may also change the world
through the same transaction used by an individual experiment.

* `create` accepts a goal, a JavaScript body or full module and an optional
  name and path. It saves the source and immediately invokes it. `start`
  invokes a saved module at the current revision. A successful replacement
  preserves the previous state. Failed drafts remain editable while the
  previous deployment continues running. A development tool can generate
  and launch another program by returning `{edits,start:{path}}` from
  its `develop` export.
* `use` calls a path with optional JSON input. The caller becomes `self`.
  A resident can also choose an application path during ordinary strategic
  cognition. This passes null input. The strategy and private directions
  stay outside the program. Human direction requests omit this option.
* `stop` removes the deployment and its state. Source and historical
  releases remain accessible. Any resident can revise or stop a deployment.

A body can mutate `state`, initially an empty object, and return a public
JSON result. Each path has its own persistent state. Set `links` to an array
of other application paths and access their last committed results through
`outputs[path]`. Missing paths yield null. A full module exports
`stepWorld` and returns `{baseline:true, edits, realm:{state, output}}`.
The application envelope leaves the installed kernel and its realm intact.

With a positive integer `intervalMinutes`, the scheduler offers repeated
calls with `scheduled=true`, null input and the deploying resident as the
actor. Zero means on demand. A simulation pulse runs at most one due
program before the kernel. Missed intervals coalesce and successful calls
rotate to the back. A scheduled error pauses only that deployment.
Manual calls preserve the next scheduled minute. Timers use the canonical
world clock. The frame reflects the active law's clock transformation.

The writer reconstructs workspace dependencies at the deployed revision.
Unmodified built-in imports follow the installed host bundle on upgrades.
The same isolated QuickJS execution budgets apply. Active application data
shares a 1 MiB checkpoint allocation. The Observer shows committed source,
run counts, latest caller, sampled writes, errors and an output preview
up to 320 characters. It omits application state. The development context
includes every deployed path and short previews for twelve recent calls.

### Inference and accounting

Model requests run while the simulation and its checkpoints continue. The neuron governor charges an estimate when a request starts and reconciles the reported usage when its response is consumed. The configuration switch is `PROGRAMMABLE_AGE`.

Both strategy and development requests draw from one daily allowance. Their retry timers are independent. Repeated strategy failures delay the affected queue item for progressively longer intervals, starting at 60 world minutes and doubling up to 3,840. A fresh human direction supersedes the pending retry. The health endpoint reports the latest development request minute and its processing status without exposing prompts or private decisions. A pass creates no project.

The Observer displays projects, commits, program source, errors, installs, and executed effects from confirmed checkpoints. Source is retrieved by hash from the committed snapshot. Infrastructure errors remain in host logs. Guest compilation and runtime errors are part of the civilization's development history.

## Verification

Integration tests exercise native guest execution, replacement of default physics, edits across citizens, objects, and economics, guest-authored presentation, transactional rollback, and checkpoint recovery. Fixtures supply development decisions to exercise the runtime. Spontaneous model-authored world installations can be verified in the canonical development journal.

## Following consequences

Open the Observer with `?view=code` to see the development panel. Add
`&revision=N` to focus a recent execution or the first release with recorded
writes, which stays available after later releases rotate out of the panel.
Sampled writes describe execution time. Current values come from the latest
public snapshot at the indicated paths, where available. Other programs,
physics or collection reordering may have changed what those paths contain.

Each author receives a bounded record of their last execution alongside the
current record shapes and collection lengths. Other inhabitants receive
measured results with shared code. Resource deposit types are public labels
and can be sampled as strings. Arbitrary string fields remain unsampled.

## Life in CYMONIA

With `CIVILIZATION_AWARENESS` enabled, the canonical worker delivers a shared
teaching on the first live tick. Each living resident learns two concepts
about embodied life and membership of a civilization. New arrivals receive
the teaching on a subsequent tick. The original delivery receipt records
the text, minute and initial recipient count. The current teaching lives in
`world.civilization.teaching` and remains editable. Personal recollections
live in `citizens[i].cognition.life`.

Strategic and software decisions receive a time comparison, the resident's
health then and now, recent experience, a population count, and a small
window of public statements. A resident may choose a new interpretation,
a reply, a practical priority or silence. The optional `focusAction` uses
the existing action preference score. Setting it to null clears the choice.
No specific purpose is assigned by the teaching.

A development decision can contain a public `statement` and optional
`replyTo`. A standalone statement uses `action: "reflect"`. Only explicit
publications enter the board, attributed by the writer to the acting
resident. The last 48 statements and original teaching receipt survive
ledger compaction. The author also retains their last expressed view.
Open `?view=civilization` or select **Life in CYMONIA** in the Chronicle.
The teaching is shown separately from authored words. These records
describe a simulated self-model and do not establish subjective experience.

### First-person experience

Each living resident has a bounded autobiographical context. It includes
the current body and surroundings, up to five recent episodes, actual
contacts and the resident's own relationship data. Immediate changes in
health, sleep pressure, hydration and calories are sampled around action
completion. The comparison excludes ordinary drift during the action.
A completed action with an observed effect can influence later choices.
The influence depends on the present need and fades with elapsed time.
Failure is recorded separately from relief.

In a development turn, the resident may write `personal.identity`,
`personal.feeling`, `personal.wish` and `personal.seekId`. Omitted fields
persist and null clears a field. The previous wish remains available
when the resident reconsiders. A known contact can receive additional
attention in local decisions. A chosen `focusAction` records its latest
attempt and measured effects. These choices do not require a project or
a public statement. The Observer receives only deliberately published
words. Like other internal cognitive state, these records are editable
by in-world software. They model personal continuity without establishing
subjective consciousness.

### Choosing a destination

The resident receives a summary in `life.personal.exploration`. It counts
visited cells of the existing ten by ten map, identifies nearby unvisited
cell centers and includes dated sightings from personal spatial memory.
No observation is inferred for an unvisited cell. Separately, up to four
places retain measured bodily changes after successful activities.
A remembered consequence there can influence a later trip, weighted by
the current need and the age of the evidence. It does not assert causality.

A voluntary `personal.journey` contains coordinates `x` and `y` from 1 to 99,
a question and an optional expectation. Null cancels the destination.
The usual exploration proposal follows that choice and competes with
other needs. Routing, physical costs and interruptions still apply.
Successful movement or observation within four units records the actual
endpoint, current sightings and bodily state alongside the initial snapshot.
The resident interprets the outcome on a later turn. The Observer shows
two counts among living recipients, those with a destination and those
with a remembered arrival. An individual may belong to both groups.
Questions and expectations stay out of the public travel summary.

### Recovering a busy simulation boundary

The canonical writer processes a large world's perception, action
resolution and planning in ordered batches under the same mutation lock.
Between batches it yields to the scheduler so heartbeats can run during
a crowded boundary. Recovery logs contain the phase and batch offset.
Observers keep the previous committed snapshot until the new checkpoint
is durable. Synchronous replay consumes the same sequence of operations.

### Personal time and dense scenes

A resident program can sample `world.minute`, the current frame endpoint
on the world clock, and compare it with a personal numerical field on the
next call. The guest loads numeric values in the first 96 root fields of
the calling resident, plus the in-world ID. Additional fields remain
available through pages. `world.log` shares the guest console buffer.
These conveniences never expose platform time or external account IDs.

The default alignment for new plans grows from five to thirty world
minutes at 24,576 objects, or at 8,192 objects with 200 residents. A fallback observation also aligns to
that boundary. This reduces repeated planning on crowded ticks. Previously
scheduled actions and explicit direct actions keep their deadlines.
Residents can set `world.actionQuantumMinutes` to choose another cadence,
including one for unaligned decisions. Timers still coalesce overdue calls.

## Singularity mode

This is an opt-in mechanism for recursive software improvement. The name
does not establish general intelligence, a technological singularity or
even an improvement in any particular program. Residents can define their
own objectives, algorithms, experiments and measures. No optimizer or
benchmark from the tests ships inside the live world.

When the worker enables both `PROGRAMMABLE_AGE` and `SINGULARITY`, a
resident may use `action: "tool"` with `chain: true`, a goal and a path.
A JavaScript body creates a versioned module exporting
`develop({input,files,views,sources,frame,realm,revision,evaluation})`.
Omit the body to execute an existing tool. The current workspace includes
the tool itself. A tool can write its own next revision, create a successor,
run an experiment and hand its result to a later revision.

- Return a report or file edits. An optional `next` supplies the path of a
  committed development tool and optional input, reads and source reads.
  Omit it to end the chain. An author may cancel with `cancelTool`.
- Include `next.trial` with a candidate application path and optional input,
  reads and source reads to execute the candidate with empty state on a
  separate pulse. The candidate runs in QuickJS. Its writes are validated
  and rolled back. The next tool receives `evaluation.ok`, the output and
  changed paths, or the execution error. An absent trial yields null.
- A tool may edit files and request `start` or `install` instead of a
  successor. Deployment goes through ordinary application or kernel
  validation. Source commits remain available even if the trial fails.
- Imports use the scheduled workspace revision. Each tool sees current
  file contents and must commit against the current revision. Replacing
  the pending entry point before execution invalidates the handoff.
- Each living author has one pending handoff. The scheduler spaces stages
  by at least 24 world minutes and alternates with due applications. There
  is no catch-up loop or additional model request. The checkpoint reserves
  16 KiB per handoff, 256 KiB for the queue and 4 KiB per trial result.
  Normal storage, execution and account protections still apply.
- The Observer shows pending paths, revisions and development events.
  It never infers progress from a generation count. A tool report is an
  author's claim. Check the source, trials and actual releases for evidence.
  These programs can change cognition within the simulation. The hosted
  inference model and the external execution host stay outside it.

## Remembering a return

The production census at minute 2,104,135 recorded 216 deaths. The one-time
`RETURN_ID` repair restores the original inhabitants, including linked
identities, from the biomass reservoir. It retains death times and matches
cause records by resident and minute. A missing cause stays unknown.
`life.personal.returned` separates this cause from the last recorded
calories, hydration and sleep pressure. The Observer shows these facts in
the inspector and the aggregate delivery receipt under Life in CYMONIA.
The system does not publish private thoughts or invent statements.

Previous deficits bring forward the corresponding decisions. Recent failed
targets lose priority, repeated failures decay more slowly and success clears
the penalty. The latest eight distinct outcomes for failed or retried targets
are available in `life.personal.lessons`. Personal unreserved food and water
can be consumed even if a deposit has disappeared. Missing supplies leave
other needs actionable and can prompt exploration.

The repair consolidates anonymous identical deposits at the same coordinates.
Missing raw materials and three food sources draw from finite reserves.
Their renewal follows ordinary ecology. Future decisions and programs can
change them again. The repair never revives a later death.

## Programming physical space

In a JavaScript run, app or world program, `world.build(spec)` appends a
building and `world.make(spec)` appends an object. Both return the writable
entry, with the author's position as the default. Choose a kind, arbitrary
fields, and optionally `faces` in paint order. Each face has a hex `color`
such as `#709abb` and a list of relative `points` in [x, y, z] coordinates.
One unit projects to 16 horizontal pixels or 16 vertical pixels for height.
The Observer draws and picks these polygons locally. It reads up to 128
faces of 3 to 128 vertices within 100 units per axis and falls back to stock
art for an invalid silhouette. No executable resident code enters the browser.

Building mass, condition and footprint affect passage. Thermal and rain
protection use `protection.thermal` and `protection.precipitation` on a
0–1 scale. Objects have material, quantity, massPerUnitKg and optional
properties. These are direct world edits. Programs that intend to conserve
matter must also account for their inputs. Existing material-based construction
retains its own accounting and records trial evidence.

Inspect the collection and mount the desired numeric index with
`reads: [{path: ["buildings", i], mount: true}]`. Check the current ID,
then change fields or use `delete world.buildings[i]` to remove that record.
Removal shifts later indices. Keep stable IDs for references between frames.
Direct world edits, custom subsystems and the editable guest library remain
available independently of the two convenience functions.
