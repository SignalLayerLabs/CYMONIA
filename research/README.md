# CYMONIA Observatory · Experiment 01

[Open the Observatory](https://cymonia.pages.dev/observatory.html) · [Registered hypotheses](PROTOCOL.md) · [Configuration](protocol.json) · [Checkpoint archive](evidence/checkpoints.tar.xz)

## Question and outcome

Can individuals learn an unknown response curve, share observations and improve the representations they use for subsequent learning? These results concern a specific instrument and numerical program search. They do not establish consciousness, human-like understanding, open-ended intelligence or a technological singularity.

The primary hypothesis **failed**. In the pilot, an adaptive linear learner made larger errors than case recall on all eight seeds. The paired difference C − B was +0.02153, bootstrap 95% interval [0.01279, 0.03189], two-sided sign-flip p = 0.0078125. A simple explanation worth testing is model misspecification. The instrument has nonlinear terms and the initial features are linear.

| Pilot condition | Mean absolute prediction error | Inverse control error |
| --- | ---: | ---: |
| A · Existing controller, uncalibrated instrument | 0.06340 | 0.09869 |
| B · Nearest personal observation | 0.00620 | 0.00925 |
| C · Online adaptive model | 0.02774 | 0.02382 |
| D · C with addressed testimony | 0.02750 | 0.02471 |
| E · D with executable program search | 0.01116 | 0.01038 |
| F · E with representation changes | 0.00343 | 0.00495 |

The D − C difference was −0.00024 (p = 0.789). The pilot recorded 3,139 addressed transfers across D, E and F and zero independent replications of reports. Message volume says little about collaboration. The exploratory E − D difference was −0.01633 (p = 0.015625). F − E was −0.00774 (p = 0.0078125). These secondary comparisons were not corrected for multiplicity. The discovery threshold of 0.08 was already met by some untrained predictions. A threshold crossing alone is weak evidence.

### Replication and failure record

On eight additional seeds with the same mechanism, the registered F − E comparison gave **−0.00994** [−0.01649, −0.00490], p = 0.0078125. E averaged 0.01114 and F averaged 0.00120. This replicates a narrow result within the same implementation. The replication and pilot each had **one held-out regression** among installed F representations (1 of 78 and 1 of 65 respectively). Local acceptance never depended on external scores. All proposals, including rejected trials, are in the archive.

There were no spontaneous births in the pilot. In separate induced branches, eight of eight children produced lower errors with inherited features than matched copies trained on the same twelve examples from the initial basis. The intervention isolates feature transfer by fast-forwarding gestation. It omits childhood and population selection. Another intervention delivered an accurate reading and a biased reading in separate copies, then requested verification. These forced trials must be distinguished from spontaneous scientific checks. See [replication.json](../site/research/replication.json) for each pair.

## Reproduce

The reference run used Node.js 24.22.3 on Linux with the checked-in QuickJS WebAssembly runtime. No network, model, credentials or package installation are needed for numerical research. Deterministic replay checks exact floating-point results, so use the same runtime for strict comparison.

```sh
node research/baseline.mjs | diff -u research/evidence/baseline.jsonl -
node --test tests/test_sovereign_development.mjs tests/test_sovereign_inquiry.mjs
mkdir -p test-results/archive
tar -xJf research/evidence/checkpoints.tar.xz -C test-results/archive
node research/replay.mjs test-results/archive
node research/run.mjs
node research/replicate.mjs
node research/replay.mjs
diff -qr site/research test-results/singularity/report
python3 -m http.server 8765 --directory site
```

Open [the local Observatory](http://127.0.0.1:8765/observatory.html). The runners accept an output directory as their first argument. Save new experiments in a separate directory. For a branch, call `resume(bytes)` with a decompressed checkpoint string and call `step(cell)` until the fixed horizon. Record an explicit intervention before altering a branch. The archive contains 192 checkpoints and 64 scoring histories. The replay verifies the protocol digest, ledger integrity, frozen evidence digests, every held-out assessment and the transitions across resumes. Git pins the files. A digest alone does not authenticate authorship.

## Architecture and migration

The original baseline is commit 4269602. The reference observations preceded development and are frozen in [baseline.jsonl](evidence/baseline.jsonl). Each of the 32 residents changed its neural weights. These weights already learn plan resolution. A and B retain this legacy learning for ordinary activity. B disables the new continual learner for the instrument. A has no instrument-specific model and predicts the range midpoint. The comparison with A measures adding the assay mechanism, not the general intelligence of the original controller.

| Layer | Existing system and changes |
| --- | --- |
| Canonical world | A Durable Object owns the only live writer. Clock boundaries drive physiology, weather, local perception, actions, births and decisions. Streaming SQLite checkpoints, paged knowledge and the hash-linked ledger retain state. The study creates isolated full engine instances from Genesis with separate clocks, people, materials, queues and ledgers. |
| Personal state | Existing perceptions, spatial memory, personal histories, learned concepts, procedures, skill practice, strategies and small neural policies remain. The new controller in [development.js](../world/development.js) initializes on a Worker tick with ADAPTIVE_COGNITION enabled. Existing IDs and brains remain in place. Old actions without forecasts finish normally. Restoring a pre-intervention checkpoint restores the earlier policy. |
| Processing | At action start, rank internal signals, retain the leading need, forecast completion using a Beta(1,1) prior and recall a personal estimate. At resolution, record body change, acquired knowledge count, practice, signed error and squared probability error. Surprise and affect adapt curiosity and confidence. Success can retain a goal and disappointment can abandon it. The next local ranking combines strategy, neural activations, prior utility, reconstructed experience, uncertainty and risk. Existing survival reflexes still preempt ordinary deliberation. |
| Memory | Eight salient episodes form a bounded recent set. Consolidated action statistics survive displacement. Recollection blends a recent action with its class estimate as it ages. Recall is explicitly marked as reconstruction. Belief, speech, procedures and relational evidence remain separate. The live Observer publishes aggregate counts only. |
| Economy and culture | Physical matter, transfer, claims, commitments, organizations, language, teaching and appraisal remain in their existing modules. The new instrument consumes mineral stock and changes physical sample temperature. Numeric testimony uses addressed transmission to a known individual within 12 units. Accuracy is revised only after remeasurement. Cultural checks use a separate Beta posterior per source. Legacy concept transmission may relay opaque identifiers without the numerical reading. |
| Programming | Production JavaScript still uses the guest kernel, editable files, QuickJS, transactional world edits and the existing recursive tool runtime. Experimental synthesis operates on numeric feature expressions. A resident composes powers, fits coefficients, emits real JavaScript, and can deploy a model using only its own validation set. E keeps its learning basis fixed. F changes the representation used by the next fit and the next program search. Parents can transmit this representation without transmitting measurements or weights. |
| Measurement | The instrument and evaluator in [experiment.mjs](experiment.mjs) sit outside the guest source bundle. No experiment invokes the hosted world. The UI loads archived JSON only. Individual examples and source are rendered as text. External evaluations use a fresh bounded VM with no host imports. There are no prompts, provider traces or pretrained-model exposures to record for these runs. Pretrained knowledge leakage in the separate live system remains unmeasured. |

## Assay and metrics

Each cell runs four residents for 432 world minutes. Once per twelve minutes, the assay offers twelve settings and the option of revisiting testimony. Selection balances novelty, personal confidence and control error. The hidden response combines seeded linear, quadratic, cubic and sinusoidal terms. The learner has no coefficient access. The family of polynomial features and the instrument range are engineered priors. This is a scheduled measurement opportunity, independent of the current ordinary action. The laboratory does not prove that independent science would arise without supplied apparatus.

The study uses identical opportunity ceilings, with zero inference calls, one measurement and up to one teaching attempt, one proposal and one guest batch per resident per round. Proposals use a personal three-to-one train/validation partition. New terms come from composition and from verified testimony. This local split is reused and can overfit. The observer separately checks 24 private settings per seed. The same hidden set is used for longitudinal reporting and never fed back. The program audit compares to the incumbent. The representation audit refits both bases against the same available evidence. Individual trials within a seed are dependent.

- Prediction and inverse control measure held-out response error and achieved error when selecting among 41 settings for an unseen target.
- Planning and calibration measure pre-observation error and the mismatch between predicted and observed absolute error. The Brier score concerns action resolution only. A resolved action can have poor material consequences.
- Retention measures reconstruction of early readings. Episode recall error concerns the last retained trace of each action type. Unsupported metrics are null.
- Adaptation compares early and late pre-observation errors. Learning rate compares six-round windows divided by the distance between their centers. Diversity measures the absolute performance gap between pairs of residents.
- Collective measures include directed transfer, distinct recipients, independent checks, verified reuse and fraction below threshold. The D − C comparison estimates the effect of enabling exchange. No shared institutional objective is imposed.
- Technology records distinguish trials, deployments, actual calls, reuse, borrowed features, held-out gains, regressions and time between first threshold crossings. Parent pointers distinguish successive versions. The archive retains failed measurements and execution faults.
- Guest batch counts are a computation proxy. Different expression sizes, model fits and world actions consume different CPU time. Equal ceilings do not establish identical physical compute. These runs cannot establish hardware-normalized acceleration, growth in general intelligence, open-ended moral reasoning, or sustained progress across generations. No such conclusion is inferred from dialogue, code volume, or the number of brain updates.
