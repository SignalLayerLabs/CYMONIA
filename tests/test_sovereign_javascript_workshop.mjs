import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis} from '../world/genesis.js';
import {advanceWorldTo,publicWorld} from '../world/engine.js';
import {activeAction,interruptAction} from '../world/actions.js';
import {applyAcceptedPlan,localDeliberation} from '../world/cognition.js';
import {learn} from '../world/epistemics.js';
import {transferObject} from '../world/materials.js';
import {resourceConceptId} from '../world/perception.js';
import {craftWorkshopDevice,validateWorkshop,workshopOpportunity,workshopProgram} from '../world/programming.js';
import {constructionOpportunity} from '../world/affordances.js';
import {runExperiment} from '../world/artifacts.js';
import {acceptAIStrategy} from '../world/strategy.js';
import {decodeWorldSnapshot,encodeWorldSnapshotParts} from '../worker/src/persistence.js';

function workshopScene(){
  const world=createSovereignGenesis({seed:53,realEpochMs:0});
  const [actor,recipient]=world.citizens;
  const timber=world.resourceDeposits.find(deposit=>deposit.type==='timber');
  world.citizens=[actor];
  actor.position={...timber.position};
  world.objects=[];
  world.resourceDeposits=[timber];
  Object.assign(actor.body,{hydration:100,calories:100,sleepPressure:0,health:100});
  Object.assign(actor.psychology,{curiosity:1,confidence:1});
  actor.knownEntityIds.push(timber.id);
  const concept=resourceConceptId(timber);
  learn(actor,concept,{kind:'observation',entityId:timber.id});
  const material={id:'workshop-timber',kind:'material',material:'timber',quantity:2,
    massPerUnitKg:1,position:{...actor.position},holderId:actor.id,condition:1};
  world.objects.push(material);
  actor.possessions.push(material.id);
  actor.plans.push({id:'gathered-before',status:'completed',affordanceFamily:'gather',
    actions:[{type:'GATHER',targetId:timber.id}]});
  return {world,actor,material,timber,recipient};
}

test('a citizen invents and runs a physical JavaScript device, including after a binary checkpoint and transfer',async()=>{
  const {world,actor,material,timber,recipient}=workshopScene();
  actor.activeGoal={source:'test-preference',actionTypes:['WORKSHOP']};
  const invention=localDeliberation(world,actor,0);
  assert.equal(invention.actions[0].type,'WORKSHOP');
  assert.match(invention.actions[0].payload.code,/world\.read\("sleepPressure"\)/);
  assert.match(invention.actions[0].payload.code,/world\.act\("GATHER"/);
  const fabrication=applyAcceptedPlan(world,actor,invention,0);
  advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1000);
  assert.equal(fabrication.status,'completed');
  const device=world.objects.find(object=>object.workshop);
  assert.equal(device.holderId,actor.id);
  assert.equal(fabrication.actions[0].payload.code,undefined);
  assert.equal(fabrication.actions[0].payload.deviceId,device.id);
  assert.equal(device.workshop.createdBy,actor.id);
  assert.equal(material.quantity+device.massPerUnitKg,2);
  assert.equal(publicWorld(world).objects.find(object=>object.id===device.id).workshop.code,device.workshop.code);
  assert.ok(world.ledger.some(event=>event.type==='DEVICE_INVENTED'&&event.payload.deviceId===device.id));

  const saved=await encodeWorldSnapshotParts(world,{binaryParts:true});
  const resumed=await decodeWorldSnapshot(saved.parts);
  const citizen=resumed.citizens[0],restoredDevice=resumed.objects.find(object=>object.id===device.id);
  const at=resumed.clock.worldMinute;
  recipient.position={...timber.position};
  recipient.knownEntityIds.push(timber.id);
  resumed.citizens.push(recipient);
  transferObject(resumed,device.id,recipient.id,at);
  assert.ok(!citizen.possessions.includes(device.id));
  assert.ok(recipient.possessions.includes(device.id));
  assert.equal(workshopProgram(resumed,citizen,at),null);

  recipient.body.sleepPressure=85;
  assert.equal(workshopProgram(resumed,recipient,at).actions[0].type,'REST');
  recipient.body.sleepPressure=0;
  const use=workshopProgram(resumed,recipient,at);
  assert.equal(use.actions[0].type,'GATHER');
  const run=applyAcceptedPlan(resumed,recipient,use,at);
  for(let i=0;i<4&&run.status==='active';i++)advanceWorldTo(resumed,activeAction(resumed,recipient).endsWorldMinute*1000);
  assert.equal(run.status,'completed');
  assert.equal(restoredDevice.workshop.runCount,1);
  assert.equal(workshopProgram(resumed,recipient,at+30),null);
  assert.deepEqual(resumed.ledger.filter(event=>event.type==='RESOURCE_GATHERED'&&event.actorId===recipient.id)
    .map(event=>event.payload.quantity),[1,2]);
});

test('the workshop rejects unsupported syntax, overlong paths and unbound results in any branch',()=>{
  const {world,actor,material}=workshopScene();
  const draft=workshopOpportunity(world,actor,0);
  const invalidSources=[
    'while (true) { world.act("REST", "self"); }',
    'world.act("OBSERVE", "self"); '.repeat(13),
    'if (world.read("health") < 0) { world.act("PICKUP", "last_salvage"); } else { world.act("REST", "self"); }',
    'world.act("GATHER", "self");',
    'world.act("EAT", "nearest_known_resource", {resourceType: "timber"});',
    'world.act("REST", "self", {attempts: 2});',
    'if (world.read("health") < 0) { world.act("REST", "self"); } else { setTimeout("REST"); }',
    ' '.repeat(3073),
    'for (let i = 0; i < 9; i++) { world.act("REST", "self"); }',
    'const n = 1; n = 2; world.act("REST", "self");',
    'world.act("EXPERIMENT", "last_output");'
  ];
  for(const code of invalidSources)assert.equal(validateWorkshop(world,actor,{...draft,code},0).ok,false,code);
  assert.equal(material.quantity,2);
  assert.ok(!world.objects.some(object=>object.workshop));
});

test('strategic cognition can submit original JavaScript for the same in-world workshop',()=>{
  const {world,actor}=workshopScene();
  const draft={...workshopOpportunity(world,actor,0),name:'Rain gauge',
    code:'if (world.read("rain") >= 0.4) { world.act("OBSERVE", "self"); } else { world.act("REST", "self"); }'};
  const strategy=acceptAIStrategy(world,actor.id,{intent:'construct',actionBias:['WORKSHOP'],workshopDraft:draft},0);
  assert.deepEqual(strategy.workshopDraft,draft);
  assert.deepEqual(workshopOpportunity(world,actor,0),draft);
  const invalid=acceptAIStrategy(world,actor.id,{intent:'construct',workshopDraft:{...draft,code:'unsupported();'}},0);
  assert.equal(invalid.workshopDraft,undefined);
  assert.notEqual(workshopOpportunity(world,actor,0).code,draft.code);
});


test('older inventors can compile new code, and a holder can rewrite a physical device to transform and study matter',()=>{
  const {world,actor,material,recipient}=workshopScene();
  material.material='clay';
  actor.workshopHistory={families:['gather','repair','build','experiment'],lastCraftWorldMinute:-720};
  const device=craftWorkshopDevice(world,actor,{name:'Original instrument',materialId:material.id,
    code:'world.act("OBSERVE", "self");'},0);
  assert.equal(device.workshop.revision,1);

  recipient.position={...actor.position};
  world.citizens=[recipient];
  transferObject(world,device.id,recipient.id,0);
  transferObject(world,material.id,recipient.id,0);
  world.clock.worldMinute=120;
  const draft={
    deviceId:device.id,name:'Material laboratory',
    code:`let work = 100;
      work = work + 50 * 2;
      if (work === 200 && world.read("health") > 10) {
        world.act("EXPERIMENT", "held_object", {operations: [{primitive: "shape", target: 0, form: "hollow", workJ: 200}]});
        world.act("EXPERIMENT", "last_output");
      }`
  };
  assert.equal(validateWorkshop(world,actor,draft,120).reason,'workshop_device_unavailable');
  const strategy=acceptAIStrategy(world,recipient.id,{intent:'construct',actionBias:['WORKSHOP'],workshopDraft:draft},120);
  assert.deepEqual(strategy.workshopDraft,draft);
  const edit=applyAcceptedPlan(world,recipient,{source:'local',affordanceFamily:'workshop',concepts:[],actions:[
    {type:'WORKSHOP',durationMinutes:10,payload:draft}
  ]},120);
  advanceWorldTo(world,activeAction(world,recipient).endsWorldMinute*1000);
  assert.equal(edit.status,'completed');
  assert.equal(device.workshop.revision,2);
  assert.equal(device.workshop.createdBy,actor.id);
  assert.equal(device.workshop.lastEditedBy,recipient.id);
  assert.equal(material.quantity,1.5,'no material is consumed by a revision');
  assert.ok(world.ledger.some(event=>event.type==='DEVICE_REPROGRAMMED'&&event.actorId===recipient.id));

  const at=world.clock.worldMinute;
  let plan=recipient.plans.find(item=>item.status==='active'&&item.programId===device.id);
  if(!plan){
    interruptAction(world,recipient,'test_focus',at);
    plan=applyAcceptedPlan(world,recipient,workshopProgram(world,recipient,at),at);
  }
  advanceWorldTo(world,activeAction(world,recipient).endsWorldMinute*1000);
  assert.equal(material.geometry?.form,'hollow');
  assert.equal(activeAction(world,recipient).targetId,material.id);
  assert.equal(activeAction(world,recipient).planId,plan.id);
  advanceWorldTo(world,activeAction(world,recipient).endsWorldMinute*1000);
  assert.equal(plan.status,'completed');
  assert.ok(world.experiments.some(experiment=>experiment.targetIds.includes(material.id)));
});


test('a scripted construction project uses the form chosen by its inventor',()=>{
  const {world,actor,material}=workshopScene();
  material.quantity=5;
  const stone={...material,id:'workshop-stone',material:'stone',quantity:6};
  world.objects.push(stone);
  actor.possessions.push(stone.id);
  actor.knownEntityIds.push(material.id,stone.id);
  runExperiment(world,actor,{targetIds:[material.id,stone.id]},0);
  craftWorkshopDevice(world,actor,{name:'Tower project',materialId:material.id,
    code:'world.act("BUILD", "new_project", {form: "tower"});'},0);
  const proposal=workshopProgram(world,actor,0,constructionOpportunity);
  assert.equal(proposal.actions.at(-1).payload.form,'tower');
  const plan=applyAcceptedPlan(world,actor,proposal,0);
  for(let i=0;i<4&&plan.status==='active';i++)advanceWorldTo(world,activeAction(world,actor).endsWorldMinute*1000);
  assert.equal(plan.status,'completed');
  const project=world.projects.find(item=>item.initiatorId===actor.id);
  assert.equal(project?.form,'tower');
  assert.ok(project.stagedMaterialObjectIds.includes(stone.id));
});
