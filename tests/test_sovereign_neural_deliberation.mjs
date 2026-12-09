import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis} from '../world/genesis.js';
import {advanceWorldTo} from '../world/engine.js';
import {applyAcceptedPlan,localDeliberation} from '../world/cognition.js';
import {chooseAffordance,enumerateAffordances,scoreAffordance} from '../world/affordances.js';
import {ensureCognitionState} from '../world/cognition-state.js';
import {createCitizenProgram} from '../world/programming.js';
import {learn} from '../world/epistemics.js';
import {resourceConceptId} from '../world/perception.js';

test('a resolved local plan trains only its actor and the learning survives a save',()=>{
  const world=createSovereignGenesis({seed:53,realEpochMs:0});
  const [actor,other]=world.citizens;
  world.citizens=[actor,other];
  other.alive=false;
  const timber=world.resourceDeposits.find(deposit=>deposit.type==='timber');
  actor.position={...timber.position};
  actor.knownEntityIds.push(timber.id);
  learn(actor,resourceConceptId(timber),{kind:'observation',entityId:timber.id});
  const candidate=enumerateAffordances(world,actor,0).find(item=>item.family==='gather');
  const proposal=chooseAffordance(world,actor,0);
  assert.equal(proposal.affordanceFamily,'gather');
  const before=JSON.stringify(actor.cognition.brain);
  const otherBefore=JSON.stringify(other.cognition.brain);
  assert.ok(before,'existing citizens receive a private neural network');
  assert.notEqual(before,otherBefore,'citizens start with distinct weights');
  const plan=applyAcceptedPlan(world,actor,proposal,0);
  const restored=JSON.parse(JSON.stringify(world));
  advanceWorldTo(restored,12_000);
  const [trained,unchanged]=restored.citizens;
  assert.equal(trained.plans.find(item=>item.id===plan.id).status,'completed');
  assert.notEqual(JSON.stringify(trained.cognition.brain),before);
  assert.equal(JSON.stringify(unchanged.cognition.brain),otherBefore);
  const restoredActor=JSON.parse(JSON.stringify(trained));
  const trainedScore=scoreAffordance(restored,restoredActor,candidate,12);
  restoredActor.cognition.brain=JSON.parse(before);
  assert.ok(trainedScore>scoreAffordance(restored,restoredActor,candidate,12));
});

test('older citizens get the same initial network whenever the save is replayed',()=>{
  const world=createSovereignGenesis({seed:31,realEpochMs:0});
  const actor=world.citizens[0];
  delete actor.cognition.brain;
  const copy=JSON.parse(JSON.stringify(actor));
  ensureCognitionState(actor,0);
  ensureCognitionState(copy,100);
  assert.ok(actor.cognition.brain);
  assert.deepEqual(actor.cognition.brain,copy.cognition.brain);
});

test('an available routine can lose to an immediate opportunity without being run',()=>{
  const world=createSovereignGenesis({seed:53,realEpochMs:0});
  const actor=world.citizens[0];
  const timber=world.resourceDeposits.find(deposit=>deposit.type==='timber');
  actor.position={...timber.position};
  actor.knownEntityIds.push(timber.id);
  learn(actor,resourceConceptId(timber),{kind:'observation',entityId:timber.id});
  const routine=createCitizenProgram(world,actor,{name:'wait',steps:[{type:'REST',selector:'self'}]},0);
  const selected=localDeliberation(world,actor,0);
  assert.equal(selected.actions.at(-1).type,'GATHER');
  assert.equal(routine.runCount,0);
});
