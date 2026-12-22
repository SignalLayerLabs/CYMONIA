import test from 'node:test';
import assert from 'node:assert/strict';
import {createSovereignGenesis,verifyLedger} from '../world/index.js';
import {knows} from '../world/epistemics.js';
import {initInquiry,observe,transmit,estimate,propose,inherit,selectInput} from '../world/inquiry.js';
import {execute} from '../research/guest.mjs';

test('testimony requires contact, carries provenance and can be contradicted',()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,b,c]=w.citizens;
  for(const person of [a,b,c])initInquiry(person);
  b.position={...a.position};
  const reading=observe(w,a,.3,.85,.5);
  assert.equal(knows(b,reading.id),false);
  assert.equal(transmit(w,a,b,reading),false);
  a.knownEntityIds.push(b.id);
  assert.ok(transmit(w,a,b,reading));
  assert.equal(transmit(w,a,b,reading),false);
  assert.equal(knows(b,reading.id),true);
  assert.equal(knows(c,reading.id),false);
  const old=b.cognition.inquiry.sources[a.id].trust;
  observe(w,b,.3,.1,.85);
  assert.ok(b.cognition.inquiry.sources[a.id].trust<old);
  assert.equal(b.cognition.inquiry.reports[0].status,'contradiction');
  assert.equal(b.cognition.inquiry.readings[0].source,b.id);
  assert.ok(verifyLedger(w));
});

test('native synthesis predicts unseen values, runs in QuickJS and transmits architecture separately from experience',()=>{
  const w=createSovereignGenesis({realEpochMs:0}),[a,child]=w.citizens;
  initInquiry(a);
  const fn=x=>.2+.65*x*x;
  for(let i=0;i<20;i++)observe(w,a,i/10-1,fn(i/10-1),.5);
  const item=propose(a,true);
  assert.ok(item.accepted);
  assert.ok(Math.abs(execute(item.source,[.73])[0]-fn(.73))<.01);
  assert.equal(execute('export function predict(){return [typeof fetch,typeof process,typeof require]}',[]).join(','),'undefined,undefined,undefined');
  assert.throws(()=>execute("import '/private.js'; export function predict(){}",[]));
  inherit(child,a,item);
  const q=child.cognition.inquiry;
  assert.equal(q.readings.length,0);
  assert.deepEqual(q.features,item.features);
  assert.notEqual(q.features,item.features);
  assert.equal(q.inheritedFrom,item.id);
});

test('case memory and adaptive generalization diverge across the same unfamiliar stimuli',()=>{
  const w=createSovereignGenesis(),[a,b]=w.citizens;
  initInquiry(a);initInquiry(b);
  for(const x of [-1,-.5,0,.5,1]){
    observe(w,a,x,.5+x*.4,.5);
    observe(w,b,x,.5-x*.4,.5);
  }
  assert.ok(estimate(a,.75)>estimate(b,.75));
  assert.ok(Math.abs(estimate(a,.75)-.8)<.01);
  assert.notEqual(estimate(a,.75),estimate(a,.75,true));
  assert.ok(Number.isFinite(selectInput(a,[-.3,.3],false)));
});

test('isolated branches replay from checkpoints and keep hidden evaluation outside brains',async()=>{
  const {start,step,assess,resume,checkpoint}=await import('../research/experiment.mjs');
  const a=start('F',994),b=start('A',994);
  assert.notEqual(a.world,b.world);
  assert.deepEqual(a.world.citizens.map(c=>c.id),b.world.citizens.map(c=>c.id));
  const baseline=JSON.stringify(b.world);
  for(let i=0;i<12;i++)step(a);
  const bytes=checkpoint(a),restored=resume(bytes);
  const before=JSON.stringify(restored.world);
  const report=assess(restored);
  assert.equal(JSON.stringify(restored.world),before);
  assert.ok(report.people.every(p=>Number.isFinite(p.mae)));
  assert.equal(JSON.stringify(b.world),baseline);
  assert.ok(!before.includes('holdout'));
  for(let i=0;i<4;i++){step(a);step(restored);}
  assert.deepEqual(checkpoint(restored),checkpoint(a));
  assert.ok(verifyLedger(a.world));
  assert.ok(a.world.objects.some(o=>o.kind==='instrument'&&Number.isFinite(o.properties.response)));
  assert.ok(a.world.ledger.some(e=>e.type==='INSTRUMENT_OBSERVED'));
  assert.ok(a.world.ledger.some(e=>e.type==='ACTION_COMPLETED'));
  assert.throws(()=>resume(bytes.replace('"round":12','"round":17')));
});

test('statistics pair by seed and count nulls, never by repeated observations',async()=>{
  const {paired}=await import('../research/statistics.mjs');
  const runs=Array.from({length:8},(_,seed)=>[{condition:'B',seed,mae:1},{condition:'C',seed,mae:.5}]).flat();
  const result=paired(runs.reverse(),'C','B');
  assert.equal(result.p,2/256);
  assert.deepEqual(result.interval,[-.5,-.5]);
  assert.equal(result.n,8);
  assert.equal(paired(runs.map(r=>({...r,mae:1})),'C','B').p,1);
  assert.throws(()=>paired(runs.slice(1),'C','B'));
});
