import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis,advanceWorldTo,verifyLedger,publicWorld} from '../world/index.js';
import {startAction} from '../world/actions.js';
import {enableDevelopment,developmentBias,reconstruct} from '../world/development.js';
import {sqliteStorage,wake} from './helpers/sovereign-sqlite.mjs';

test('prediction and actual resolution change independent policies after a checkpoint',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const {instance}=await wake(storage),w=instance.world;
  w.citizens.length=2;
  const [a,b]=w.citizens;
  b.psychology=structuredClone(a.psychology);
  enableDevelopment(w);
  const target=w.resourceDeposits[1];
  for(const [i,c] of w.citizens.entries()){
    c.position={...target.position};
    c.body.calories=24;
    startAction(w,c,{type:'EAT',targetId:i?'gone':target.id,durationMinutes:5});
  }
  advanceWorldTo(w,w.clock.realEpochMs+12000);
  const first=a.cognition.development,second=b.cognition.development;
  assert.ok(first.episodes[0].actual>second.episodes[0].actual);
  assert.notDeepEqual(first.model,second.model);
  const action={type:'EAT'};
  assert.ok(developmentBias(a,action)>developmentBias(b,action));
  assert.equal(first.episodes[0].source,'experience');
  assert.ok(first.episodes[0].error>0);
  assert.ok(verifyLedger(w));
  await instance.persist({forceSeal:true});
  const restored=(await wake(storage)).instance.world;
  assert.deepEqual(restored.citizens[0].cognition.development,first);
  assert.equal(publicWorld(restored).citizens[0].cognition,undefined);
});

test('retrieval marks uncertain reconstructions and cannot rewrite the original experience',()=>{
  const w=createSovereignGenesis({realEpochMs:0});w.citizens.length=1;
  enableDevelopment(w);
  const c=w.citizens[0];
  startAction(w,c,{type:'REST',durationMinutes:2});
  advanceWorldTo(w,5000);
  const original=structuredClone(c.cognition.development);
  const recent=reconstruct(c,'REST',5),remote=reconstruct(c,'REST',50000);
  assert.ok(remote.confidence<recent.confidence);
  assert.equal(remote.source,'reconstruction');
  assert.notEqual(remote.estimate,recent.estimate);
  assert.deepEqual(c.cognition.development,original);
});

test('live migration happens on the worker tick, preserves individual state, and exposes only aggregate activity',async t=>{
  const storage=sqliteStorage();t.after(()=>storage.db.close());
  const env={CIVILIZATION_AWARENESS:'true',ADAPTIVE_COGNITION:'true'};
  const {instance}=await wake(storage,env);
  const w=instance.world;
  await instance.tick();
  const a=w.citizens[0],d=a.cognition.development;
  assert.equal(d.identity,a.id);
  assert.notEqual(d,w.citizens[1].cognition.development);
  await instance.tick();
  assert.equal(a.cognition.development,d);
  const summary=publicWorld(w).civilization.development;
  assert.equal(summary.residents,100);
  assert.equal(summary.observedActions,w.citizens.reduce((n,c)=>n+c.cognition.development.experience,0));
  assert.deepEqual(Object.keys(summary).sort(),['observedActions','residents']);
});
