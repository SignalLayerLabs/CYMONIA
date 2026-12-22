import {compactLedger} from '../world/ledger.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';
import {createSovereignGenesis,publicWorld,advanceWorldTo} from '../world/index.js';
import {createHumanAvatar} from '../world/engine.js';
import {killCitizen} from '../world/biology.js';
import {totalTrackedMass} from '../world/materials.js';
import {survivalFallback} from '../world/cognition.js';
import {lifeContext,rememberAction,bodySnapshot} from '../world/civilization.js';
import * as repair from '../world/system-repair.js';

const RETURN_ID='2026-12-22-population-return',at=2104135;
function incident(w){
  w.clock.worldMinute=at;
  w.environment.temperatureC=18;
  for(const d of w.resourceDeposits)d.type='water';
  for(let i=0;i<20;i++)w.resourceDeposits.push({type:'new matter',quantity:10,position:{x:50,y:50}});
  for(const c of w.citizens){
    Object.assign(c.body,{health:0,calories:0,sleepPressure:100});
    killCitizen(w,c,'disease_or_biology',at-1);
    delete c.lastDeath; // old checkpoint
  }
}
test('real wake restores the same identities once and remembers only supported evidence',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world;
  const linked=createHumanAvatar(w,{externalId:'github:private'});
  linked.skills.gather=.83;
  incident(w);
  const c=w.citizens[0];
  const corpse=w.objects.find(o=>o.provenance?.citizenId===c.id);
  delete corpse.provenance.cause;
  compactLedger(w,1); // simulate unavailable record
  const mass=totalTrackedMass(w);
  await instance.persist({forceSeal:true});
  const restored=(await wake(storage,{RETURN_ID})).instance,r=restored.world;
  assert.equal(r.citizens.filter(c=>c.alive).length,101);
  assert.ok(Math.abs(totalTrackedMass(r)-mass)<.00001);
  const survivor=r.citizens.at(-1),memory=lifeContext(r,survivor).personal.returned;
  assert.equal(survivor.externalId,linked.externalId);
  assert.equal(survivor.skills.gather,.83);
  assert.equal(memory.cause,'disease_or_biology');
  assert.equal(memory.deathMinute,at-1);
  assert.equal(memory.returnMinute,at);
  assert.equal(memory.conditions.calories,0);
  assert.equal(lifeContext(r,r.citizens[0]).personal.returned.cause,'unknown');
  assert.equal(publicWorld(r).civilization.returned.population,101);
  assert.equal(publicWorld(r).citizens.at(-1).returned.cause,memory.cause);
  assert.equal(r.resourceDeposits.filter(d=>d.type==='water').length,6);
  assert.equal(r.resourceDeposits.find(d=>d.type==='new matter').quantity,200);
  assert.ok(r.resourceDeposits.every(d=>d.id));
  for(const type of ['food','stone','timber','clay','ore'])assert.ok(r.resourceDeposits.some(d=>d.type===type));
  killCitizen(r,survivor,'later',at+1);
  r.clock.worldMinute++;
  await restored.persist({forceSeal:true});
  const again=(await wake(storage,{RETURN_ID})).instance.world;
  assert.equal(again.citizens.at(-1).alive,false);
  assert.equal(again.citizens.at(-1).lastDeath.cause,'later');
  assert.equal(lifeContext(again,again.citizens[0]).personal.returned.deathMinute,at-1);
});

test('return is scoped to the incident and changes actual decisions, including after failed attempts',()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[c,other]=w.citizens;
  incident(w);
  assert.equal(repair.applyReturn(w,'wrong'),false);
  other.deathWorldMinute=at+1;
  w.clock.worldMinute++;
  assert.equal(repair.applyReturn(w,RETURN_ID),true);
  assert.equal(other.alive,false);
  assert.equal(repair.applyReturn(w,RETURN_ID),false);
  c.body.calories=42;
  const meal=()=>survivalFallback(w,c).actions.at(-1);
  const first=meal();
  assert.equal(first.type,'EAT');
  rememberAction(c,{...first,endsWorldMinute:w.clock.worldMinute},false,bodySnapshot(c));
  assert.notEqual(meal().targetId,first.targetId);
  assert.equal(lifeContext(w,c).personal.lessons.at(-1).failed,true);
  advanceWorldTo(w,w.clock.realEpochMs+(w.clock.worldMinute+180)*1000);
  assert.ok(c.body.calories>42);
});

test('a missing food source cannot monopolize sleep, drinking or exploration in the cold',()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[c]=w.citizens;
  incident(w);repair.applyReturn(w,RETURN_ID);
  w.resourceDeposits=w.resourceDeposits.filter(d=>d.type!=='food');
  w.environment.temperatureC=2;
  Object.assign(c.body,{calories:0,hydration:18,sleepPressure:100});
  assert.equal(survivalFallback(w,c).actions.at(-1).type,'DRINK');
  c.body.hydration=90;
  assert.equal(survivalFallback(w,c).actions.at(-1).type,'SLEEP');
  c.body.sleepPressure=5;
  assert.equal(survivalFallback(w,c).actions[0].type,'MOVE');
});

test('a resident eats a carried supply when the landscape has no food, without spending reserved stock',async()=>{
  const {applyAcceptedPlan}=await import('../world/cognition.js');
  const w=createSovereignGenesis({realEpochMs:0}),[c]=w.citizens;
  w.citizens=[c];
  w.resourceDeposits=[];
  const supply={kind:'gathered_material',holderId:c.id,material:'food',quantity:1,condition:1,massPerUnitKg:1};
  const bag={...supply,id:'bag'},reserved={...supply,id:'reserved',reservedProjectId:'wall'};
  w.objects=[reserved,bag];
  c.knownEntityIds.push(reserved.id,bag.id);
  Object.assign(c.body,{calories:0,hydration:90,sleepPressure:100});
  const mass=totalTrackedMass(w);
  const plan=survivalFallback(w,c);
  assert.equal(plan.actions[0].targetId,'bag');
  applyAcceptedPlan(w,c,plan);
  advanceWorldTo(w,w.actions.at(-1).endsWorldMinute*1000);
  assert.equal(bag.quantity,.7);
  assert.equal(reserved.quantity,1);
  assert.ok(c.body.calories>=24);
  assert.ok(Math.abs(totalTrackedMass(w)-mass)<.00001);
  assert.equal(w.ledger.findLast(e=>e.type==='ATE_RESOURCE').payload.objectId,bag.id);
});

test('projected faces are data only and selection follows the custom silhouette',async()=>{
  const {projectFaces,MedievalArt}=await import('../site/medieval-art.js');
  const points=[[0,0,0],[1,0,0],[0,0,2]];
  const faces=projectFaces([{points,color:'#ff6677'},{points,color:'url(bad)'},{points:[null],color:'#bbbbbb'}]);
  assert.deepEqual(faces,[{color:'#ff6677',points:[0,0,16,8,0,-32]}]);
  assert.equal(MedievalArt.prototype.hitTest({x:20,y:80,zoom:2,faces},27,61),true);
  assert.equal(MedievalArt.prototype.hitTest({x:20,y:80,zoom:2,faces},2,61),false);
});
