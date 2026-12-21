import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis} from '../world/genesis.js';
import {learn} from '../world/epistemics.js';
import {resourceConceptId,recordExplorationVisit,explorationCellKey} from '../world/perception.js';
import {recordAffordanceOutcome} from '../world/cognition-state.js';
import {chooseAffordance,enumerateAffordances,scoreAffordance,explorationTarget} from '../world/affordances.js';
import {applyAcceptedPlan} from '../world/cognition.js';
import {advanceWorldTo} from '../world/engine.js';

function reveal(world,citizen,deposit){
  citizen.position={...deposit.position};
  if(!citizen.knownEntityIds.includes(deposit.id))citizen.knownEntityIds.push(deposit.id);
  learn(citizen,resourceConceptId(deposit),{kind:'observation',eventId:`seen:${deposit.id}`,entityId:deposit.id});
}

function hold(world,citizen,deposit,id=`held:${deposit.type}`){
  const object={id,kind:'gathered_material',material:deposit.type,quantity:1,massPerUnitKg:1,properties:null,holderId:citizen.id,position:{...citizen.position},condition:1,provenance:{type:'GATHERED',depositId:deposit.id}};
  world.objects.push(object);citizen.possessions.push(object.id);return object;
}

test('curious citizen gathers then experiments on an untested material',()=>{
  const world=createSovereignGenesis({seed:31,realEpochMs:0});
  const citizen=world.citizens[0],deposit=world.resourceDeposits.find(d=>d.type==='timber');
  reveal(world,citizen,deposit);
  citizen.psychology.curiosity=1;
  const first=chooseAffordance(world,citizen,0);
  assert.equal(first.actions.at(-1).type,'GATHER');
  hold(world,citizen,deposit);
  const second=chooseAffordance(world,citizen,30);
  assert.equal(second.actions[0].type,'EXPERIMENT');
});

test('invalid targets are excluded and an isolated citizen falls back safely',()=>{
  const world=createSovereignGenesis({seed:31,realEpochMs:0});
  const citizen=world.citizens[0];
  citizen.knownEntityIds=[citizen.id];
  citizen.knowledge=[];
  citizen.body.sleepPressure=10;citizen.body.hydration=80;citizen.body.calories=80;
  const proposal=chooseAffordance(world,citizen,0);
  assert.ok(['MOVE','OBSERVE','REST'].includes(proposal.actions[0].type));
  assert.equal((proposal.actions[0].concepts||[]).length,0);
});

test('social drive and trust raise communication and teaching utility',()=>{
  const world=createSovereignGenesis({seed:41,realEpochMs:0});
  const [citizen,other]=world.citizens;
  other.position={...citizen.position};
  citizen.knownEntityIds.push(other.id);
  learn(citizen,'shared:test',{kind:'observation',eventId:'shared'});
  citizen.relationships[other.id]={familiarity:.8,trust:.85,affection:.4,fear:0,obligation:0};
  citizen.psychology.socialDrive=.95;
  const candidates=enumerateAffordances(world,citizen,0);
  const communicate=candidates.find(x=>x.family==='communicate');
  const teach=candidates.find(x=>x.family==='teach');
  assert.ok(communicate);assert.ok(teach);
  const socialScore=scoreAffordance(world,citizen,communicate,0);
  const teachingScore=scoreAffordance(world,citizen,teach,0);
  citizen.psychology.socialDrive=.05;
  citizen.relationships[other.id].trust=.05;
  assert.ok(socialScore>scoreAffordance(world,citizen,communicate,0));
  assert.ok(teachingScore>scoreAffordance(world,citizen,teach,0));
});

test('distance, risk aversion, cooldown, and failure lower utility',()=>{
  const world=createSovereignGenesis({seed:43,realEpochMs:0});
  const citizen=world.citizens[0],deposit=world.resourceDeposits.find(d=>d.type==='stone');
  reveal(world,citizen,deposit);
  const near=enumerateAffordances(world,citizen,100).find(x=>x.family==='gather'&&x.proposal.actions.at(-1).targetId===deposit.id);
  citizen.psychology.riskTolerance=1;
  const nearScore=scoreAffordance(world,citizen,near,100);
  citizen.position={x:95,y:95};
  citizen.psychology.riskTolerance=0;
  const far=enumerateAffordances(world,citizen,100).find(x=>x.family==='gather'&&x.proposal.actions.at(-1).targetId===deposit.id);
  const farScore=scoreAffordance(world,citizen,far,100);
  assert.ok(nearScore>farScore);
  recordAffordanceOutcome(citizen,'gather',{ok:false,reason:'blocked'},100);
  assert.ok(scoreAffordance(world,citizen,far,101)<farScore);
});

test('held material creates transfer and transformation affordances without a COOPERATE action',()=>{
  const world=createSovereignGenesis({seed:47,realEpochMs:0});
  const [citizen,other]=world.citizens,deposit=world.resourceDeposits.find(d=>d.type==='clay');
  reveal(world,citizen,deposit);const object=hold(world,citizen,deposit);
  other.position={...citizen.position};citizen.knownEntityIds.push(other.id);
  citizen.relationships[other.id]={familiarity:.8,trust:.8,affection:.4,fear:0,obligation:.2};
  learn(citizen,`tested:${object.id}`,{kind:'experiment',eventId:'tested',evidence:{entityId:object.id,property:'hardness',value:.25}});
  const candidates=enumerateAffordances(world,citizen,200);
  assert.ok(candidates.some(x=>x.family==='transfer'));
  assert.ok(candidates.some(x=>x.family==='transform'));
  assert.equal(candidates.some(x=>x.proposal.actions.some(a=>a.type==='COOPERATE')),false);
});

test('resolved local plans feed bounded outcome learning',()=>{
  const world=createSovereignGenesis({seed:53,realEpochMs:0});
  const citizen=world.citizens[0],deposit=world.resourceDeposits.find(d=>d.type==='timber');
  reveal(world,citizen,deposit);citizen.body.hydration=90;citizen.body.calories=90;citizen.body.sleepPressure=10;
  const selected=chooseAffordance(world,citizen,0);
  assert.equal(selected.affordanceFamily,'gather');
  applyAcceptedPlan(world,citizen,selected,0);
  advanceWorldTo(world,20_000);
  assert.equal(citizen.cognition.local.outcomes.gather.successes,1);
});


test('exploration targets spread Genesis citizens across the map',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0});
  const targets=world.citizens.map(c=>explorationTarget(world,c,0));
  const xs=targets.map(p=>p.x),ys=targets.map(p=>p.y);
  const cells=new Set(targets.map(p=>`${Math.floor(p.x/10)}:${Math.floor(p.y/10)}`));
  assert.ok(Math.max(...xs)-Math.min(...xs)>65);
  assert.ok(Math.max(...ys)-Math.min(...ys)>65);
  assert.ok(cells.size>=24);
  assert.ok(targets.filter(p=>p.x<25||p.x>75||p.y<25||p.y>75).length>=45);
});

test('crowding increases exploration utility and encourages dispersion',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0}),citizen=world.citizens[0];
  const crowded=enumerateAffordances(world,citizen,0).find(x=>x.family==='explore');
  for(let i=1;i<world.citizens.length;i++)world.citizens[i].position={x:95,y:95};
  const dispersed=enumerateAffordances(world,citizen,0).find(x=>x.family==='explore');
  assert.ok(crowded.utility>dispersed.utility);
});


test('an active construction project outranks free exploration until useful work is completed',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0});
  const citizen=world.citizens[0];

  citizen.position={x:50,y:50};
  citizen.body.hydration=100;
  citizen.body.calories=100;
  citizen.body.sleepPressure=0;
  citizen.psychology.curiosity=1;
  citizen.psychology.noveltySeeking=1;

  const concept='test:construction';
  learn(citizen,concept,{kind:'observation',eventId:'test:construction'});

  world.designs.push({
    id:'design:test',
    creatorId:citizen.id,
    concepts:[concept],
    materials:{timber:2},
    workMinutes:240,
    functionConcept:null,
    createdWorldMinute:0,
    origin:'test'
  });

  world.projects.push({
    id:'project:test',
    designId:'design:test',
    initiatorId:citizen.id,
    site:{x:52,y:50},
    terrainKind:'meadow',
    foundationFactor:1,
    materialObjectIds:[],
    workRequiredMinutes:240,
    workDoneMinutes:120,
    status:'construction',
    createdWorldMinute:0,
    footprintRadius:2.4
  });

  const candidates=enumerateAffordances(world,citizen,500);
  const build=candidates.find(x=>x.key==='build:project:test');
  const explore=candidates.find(x=>x.family==='explore');

  assert.ok(build);
  assert.ok(explore);
  assert.ok(
    scoreAffordance(world,citizen,build,500)>
    scoreAffordance(world,citizen,explore,500)
  );
});


test('frontier exploration prefers the remaining unknown sector',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0}),citizen=world.citizens[0];
  citizen.explorationMap={};
  for(let y=0;y<10;y++)for(let x=0;x<10;x++){
    if(x===9&&y===9)continue;
    recordExplorationVisit(citizen,{x:5+x*10,y:5+y*10},100);
  }
  const target=explorationTarget(world,citizen,180);
  assert.equal(explorationCellKey(target),'9:9');
});

test('crowded center drives exploration toward less occupied territory',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0}),citizen=world.citizens[0];
  citizen.position={x:50,y:50};
  for(let i=1;i<world.citizens.length;i++)world.citizens[i].position={x:50+(i%3)*.2,y:50+(i%5)*.2};
  const target=explorationTarget(world,citizen,270);
  const targetCrowd=world.citizens.filter(c=>c.alive&&Math.hypot(c.position.x-target.x,c.position.y-target.y)<=10).length;
  const centerCrowd=world.citizens.filter(c=>c.alive&&Math.hypot(c.position.x-50,c.position.y-50)<=10).length;
  assert.ok(targetCrowd<centerCrowd);
  assert.ok(Math.hypot(target.x-50,target.y-50)>20);
});

test('physical shelter need can still produce a new construction plan that travels before building',()=>{
  const world=createSovereignGenesis({seed:20260915,realEpochMs:0}),citizen=world.citizens[0];
  citizen.position={x:50,y:50};
  citizen.explorationMap={};
  recordExplorationVisit(citizen,{x:85,y:85},100);
  for(let i=1;i<world.citizens.length;i++)world.citizens[i].position={x:50+(i%4)*.15,y:50+(i%6)*.15};

  // New construction is no longer justified by empty/explored land alone.
  // Give the builder an actual unsheltered physical need.
  citizen.body.sleepPressure=90;
  citizen.body.exposure={
    terrain:'meadow',
    rainExposure:.65,
    thermalProtection:0,
    precipitationProtection:0,
    shelterId:null
  };

  const timber=world.resourceDeposits.find(d=>d.type==='timber');
  reveal(world,citizen,timber);
  citizen.position={x:50,y:50};

  const a=hold(world,citizen,timber,'held:timber:a');
  const b=hold(world,citizen,timber,'held:timber:b');
  learn(citizen,'tested:a',{kind:'experiment',eventId:'tested:a',evidence:{entityId:a.id,property:'hardness',value:.5}});
  learn(citizen,'tested:b',{kind:'experiment',eventId:'tested:b',evidence:{entityId:b.id,property:'hardness',value:.5}});

  const candidate=enumerateAffordances(world,citizen,500).find(x=>x.key?.startsWith('build:new:'));
  assert.ok(candidate);
  assert.equal(candidate.proposal.actions.at(-1).type,'BUILD');
  assert.equal(candidate.proposal.actions.at(-1).durationMinutes,15);
  assert.equal(candidate.proposal.actions.at(-1).payload.demandEvidence.generation,2);
  assert.ok(candidate.proposal.actions.some(action=>action.type==='MOVE'));
});


test('family cooldown suppresses immediate routine repetition',()=>{
  const world=createSovereignGenesis({seed:61,realEpochMs:0});
  const citizen=world.citizens[0],deposit=world.resourceDeposits.find(d=>d.type==='timber');
  reveal(world,citizen,deposit);
  citizen.body.hydration=90;citizen.body.calories=90;citizen.body.sleepPressure=10;
  const gather=enumerateAffordances(world,citizen,100).find(x=>x.family==='gather'&&x.targetId===deposit.id);
  const before=scoreAffordance(world,citizen,gather,100);
  recordAffordanceOutcome(citizen,'gather',{ok:true},100);
  const during=scoreAffordance(world,citizen,gather,101);
  const later=scoreAffordance(world,citizen,gather,500);
  assert.ok(during<before);
  assert.ok(later>during);
});

test('site search preserves ranked choices and samples terrain only until a valid footprint wins',async()=>{
  const {proposeBuildSite}=await import('../world/affordances.js');
  const w=createSovereignGenesis({realEpochMs:0}),c=w.citizens[0];
  c.knownEntityIds.push(...w.resourceDeposits.map(d=>d.id));
  c.explorationMap=Object.fromEntries(Array.from({length:80},(_,i)=>[[i%10,Math.floor(i/10)].join(':'),{visits:i+1}]));
  w.environment.precipitation=0;
  let samples=0;
  Object.defineProperty(w.environment,'soilMoisture',{get(){samples++;return 0;}});
  const site=proposeBuildSite(w,c,0);
  assert.ok(Math.hypot(site.x-56.708597149620964,site.y-47.04161475730054)<1e-9);
  assert.ok(samples>=97&&samples<432*97);
  assert.deepEqual(explorationTarget(w,c,0),{x:25,y:95});
  w.buildings.push({position:site});
  assert.notDeepEqual(proposeBuildSite(w,c,0),site);
});
