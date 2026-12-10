import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis} from '../world/genesis.js';
import {advanceWorldTo} from '../world/engine.js';
import {activeAction,startAction} from '../world/actions.js';
import {enumerateAffordances} from '../world/affordances.js';
import {applyAcceptedPlan} from '../world/cognition.js';
import {knows,knowsEntity,learn} from '../world/epistemics.js';
import {objectConceptId,resourceConceptId} from '../world/perception.js';
import {runExperiment} from '../world/artifacts.js';
import {authorProgram,availableProgram,createCitizenProgram} from '../world/programming.js';

function scene(){
  const world=createSovereignGenesis({seed:53,realEpochMs:0});
  const actor=world.citizens[0];
  world.citizens=[actor];world.objects=[];
  Object.assign(actor.body,{hydration:100,calories:100,sleepPressure:0,health:100});
  Object.assign(actor.psychology,{curiosity:1,confidence:1});
  return {world,actor};
}

function object(id,material,actor,holderId=null){
  return {id,kind:'material',material,quantity:4,massPerUnitKg:1,position:{...actor.position},holderId,condition:1};
}

test('passing sightings remain actionable without growing private knowledge until the actor engages',()=>{
  const {world,actor}=scene(),sample=object('nearby','stone',actor);
  world.objects.push(sample);
  startAction(world,actor,{type:'REST',durationMinutes:60},0);
  advanceWorldTo(world,15_000);
  assert.equal(knowsEntity(actor,sample.id),true);
  assert.equal(actor.knownEntityIds.includes(sample.id),false);
  assert.equal(knows(actor,objectConceptId(sample)),false);
  applyAcceptedPlan(world,actor,{source:'local',concepts:[],actions:[
    {type:'PICKUP',durationMinutes:5,targetId:sample.id,concepts:[]}
  ]},15);
  advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1000);
  assert.equal(sample.holderId,actor.id);
  assert.equal(actor.knownEntityIds.includes(sample.id),true);
  assert.equal(knows(actor,objectConceptId(sample)),true);
});

test('citizens can choose and carry out demolition of a sound known structure',()=>{
  const {world,actor}=scene();
  world.buildings.push({id:'intact-wall',position:{...actor.position},massKg:12,condition:1,
    materials:{stone:12},protection:{thermal:.3,precipitation:.3},provenance:{initiatorId:actor.id}});
  actor.knownEntityIds.push('intact-wall');
  const choices=enumerateAffordances(world,actor,0);
  assert.ok(choices.some(item=>item.family==='dismantle'&&item.targetId==='intact-wall'));
  const destroy=choices.find(item=>item.family==='destroy'&&item.targetId==='intact-wall');
  assert.ok(destroy);
  applyAcceptedPlan(world,actor,destroy.proposal,0);
  advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1_000);
  assert.ok(world.buildings[0].condition<1);
  assert.ok(world.ledger.some(event=>event.type==='DESTRUCTION_ATTEMPT'&&event.actorId===actor.id));
});

test('material experiments can justify a citizen-initiated construction project without a shelter deficit',()=>{
  const {world,actor}=scene();
  world.objects=[object('trial-stone','stone',actor,actor.id),object('trial-timber','timber',actor,actor.id)];
  actor.knownEntityIds.push(...world.objects.map(item=>item.id));
  const experiment=runExperiment(world,actor,{targetIds:world.objects.map(item=>item.id)},0);
  const build=enumerateAffordances(world,actor,0).find(item=>item.proposal.actions.at(-1)?.payload?.initiative==='material_trial');
  assert.ok(build);
  applyAcceptedPlan(world,actor,build.proposal,0);
  const plan=actor.plans.at(-1);
  while(plan.status==='active')advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1_000);
  assert.equal(plan.status,'completed');
  const event=world.ledger.find(item=>item.type==='CONSTRUCTION_STARTED');
  assert.equal(event.actorId,actor.id);
  assert.deepEqual(event.payload.initiativeEvidence.experimentIds,[experiment.id]);
});

test('local deliberation turns successful actions into a citizen-authored program, then executes it',()=>{
  const {world,actor}=scene();
  const timber=world.resourceDeposits.find(deposit=>deposit.type==='timber');
  actor.position={...timber.position};world.resourceDeposits=[timber];
  actor.knownEntityIds.push(timber.id);
  const concept=resourceConceptId(timber);
  learn(actor,concept,{kind:'observation',entityId:timber.id});
  actor.plans.push({id:'rested',status:'completed',affordanceFamily:'rest',actions:[{type:'REST'}]});
  actor.psychology.curiosity=.3;
  actor.activeGoal={source:'test-preference',actionTypes:['PROGRAM']};
  const gather=applyAcceptedPlan(world,actor,{source:'local',affordanceFamily:'gather',concepts:[concept],actions:[
    {type:'GATHER',durationMinutes:12,targetId:timber.id,concepts:[concept],payload:{quantity:1}}
  ]},0);
  advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1_000);
  assert.equal(activeAction(world,actor).type,'PROGRAM');
  advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1_000);
  const program=actor.programs.find(item=>item.source==='citizen-authored'&&item.sourcePlanId===gather.id);
  assert.ok(program);
  assert.deepEqual(program.steps.map(step=>step.type),['GATHER','REST']);
  const saved=JSON.parse(JSON.stringify(world));
  assert.ok(availableProgram(saved,saved.citizens[0],world.clock.worldMinute+120));
  actor.activeGoal={source:'test-preference',actionTypes:['GATHER']};
  advanceWorldTo(world,(world.clock.worldMinute+240)*1_000);
  assert.ok(world.ledger.some(event=>event.type==='PROGRAM_TRIGGERED'&&event.payload.programId===program.id));
  assert.ok(world.ledger.some(event=>event.type==='RESOURCE_GATHERED'&&event.worldMinute>program.createdWorldMinute));
});

test('a demolition program binds fresh salvage after a save and starts construction with it',()=>{
  const {world,actor}=scene(),prior={id:'earlier-wall',condition:0,massKg:0};
  const wall={id:'wall-to-reuse',position:{...actor.position},massKg:12,condition:.02,
    materials:{stone:12},protection:{thermal:.3,precipitation:.3},provenance:{initiatorId:actor.id}};
  world.buildings.push(prior,wall);
  const material=object('previously-tested-timber','timber',actor,actor.id);
  world.objects.push(material);
  actor.knownEntityIds.push(wall.id,material.id);
  runExperiment(world,actor,{targetIds:[material.id]},0);
  actor.plans.push({id:'earlier-demolition',status:'completed',affordanceFamily:'dismantle',
    actions:[{type:'DISMANTLE',targetId:prior.id}]});
  const program=authorProgram(world,actor,'earlier-demolition',0);
  assert.deepEqual(program.steps.map(step=>step.type),['DISMANTLE','PICKUP','EXPERIMENT','BUILD']);
  const available=availableProgram(world,actor,0);
  assert.deepEqual(available.actions.map(action=>action.type),['DISMANTLE']);
  const plan=applyAcceptedPlan(world,actor,available,0);
  advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1_000);
  const destroyed=world.ledger.find(event=>event.type==='ENTITY_DESTROYED');
  assert.equal(destroyed.payload.targetId,wall.id);
  const [salvageId]=destroyed.payload.salvageObjectIds;
  assert.equal(activeAction(world,actor).targetId,salvageId);
  const resumed=JSON.parse(JSON.stringify(world)),citizen=resumed.citizens[0];
  const resumedPlan=citizen.plans.find(item=>item.id===plan.id);
  for(let i=0;i<6&&resumedPlan.status==='active';i++){
    advanceWorldTo(resumed,activeAction(resumed,citizen).endsWorldMinute*1_000);
  }
  assert.equal(resumedPlan.status,'completed');
  const project=resumed.projects.find(item=>item.initiatorId===citizen.id);
  assert.ok(project?.stagedMaterialObjectIds.includes(salvageId));
  assert.ok(project.initiativeEvidence.experimentIds.length>=2);
});

test('program compilation rejects a selector whose producer is missing',()=>{
  const {world,actor}=scene();
  assert.throws(()=>createCitizenProgram(world,actor,{binding:'live',steps:[
    {type:'PICKUP',selector:'last_salvage'}
  ]}),/program_salvage_unbound/);
});
