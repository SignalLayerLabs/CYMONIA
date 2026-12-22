import {rng} from '../world/rng.js';
import {mean,protocol} from './experiment.mjs';

export function paired(runs,left,right,metric='mae'){
  const values=condition=>new Map(runs.filter(r=>r.condition===condition).map(r=>[r.seed,r[metric]]));
  const a=values(left),b=values(right);
  const differences=[...new Set(runs.map(r=>r.seed))].sort((a,b)=>a-b).map(seed=>{
    if(!Number.isFinite(a.get(seed))||!Number.isFinite(b.get(seed)))throw Error('Missing matched endpoint');
    return a.get(seed)-b.get(seed);
  });
  const n=differences.length;
  if(!n||n>20)throw Error('Exact test requires 1–20 pairs');
  const effect=mean(differences);
  let extreme=0;
  for(let mask=0;mask<2**n;mask++){
    const flipped=differences.map((v,i)=>mask&(1<<i)?v:-v);
    if(Math.abs(mean(flipped))>=Math.abs(effect)-1e-14)extreme++;
  }
  const random=rng('bootstrap/'+metric);
  const draws=Array.from({length:5000},()=>mean(differences.map(()=>differences[Math.floor(random()*n)]))).sort((a,b)=>a-b);
  return {left,right,metric,n,effect,p:extreme/2**n,interval:[draws[125],draws[4874]],differences};
}

export function summarize(cell,scores){
  const final=scores.at(-1),people=final.people,ledger=cell.world.ledger;
  const avg=key=>mean(people.map(p=>p[key]).filter(Number.isFinite));
  const outcomes=cell.proposals.map(item=>{
    const audit=scores[item.round-1].audits.find(a=>a.id===item.id);
    return {...audit,author:item.author,round:item.round,installed:item.accepted,recursive:item.recursive};
  });
  const accepted=outcomes.filter(a=>a.installed);
  const tested=accepted.filter(a=>a.recursive);
  const discoveries=people.map(person=>{
    const first=scores.find(s=>s.people.some(p=>p.id===person.id&&p.mae<protocol.discoveryMAE));
    if(!first)return null;
    return {actor:person.id,round:first.round,independent:!cell.transfers.some(t=>t.to===person.id&&t.round<=first.round)};
  }).filter(Boolean).sort((a,b)=>a.round-b.round);
  const diversity=mean(people.flatMap((p,i)=>people.slice(i+1).map(q=>Math.abs(p.mae-q.mae))));
  const lessons=ledger.filter(e=>e.type==='REPORT_CHECKED');
  const successful=lessons.filter(e=>e.payload.status==='replicated').length;
  const implementations=cell.trace.filter(t=>t.method);
  const start=mean(scores.slice(0,6).map(s=>s.mae)),end=mean(scores.slice(-6).map(s=>s.mae));
  const progression=Array.from({length:3},(_,i)=>mean(scores.slice(i*12,i*12+12).map(s=>s.mae)));
  return {seed:cell.seed,condition:cell.condition,mae:final.mae,inverse:final.inverse,
    trajectory:scores.map(s=>s.mae),progression,learningRate:(start-end)/30,
    living:people.filter(p=>p.alive).length,observations:cell.trace.length,
    actions:ledger.filter(e=>e.type==='ACTION_COMPLETED').length,
    planning:avg('planning'),calibration:avg('calibration'),adaptation:avg('adaptation'),
    retention:avg('retention'),memoryError:avg('memoryError'),diversity,
    transfers:cell.transfers.length,verified:successful,contradictions:lessons.length-successful,
    transferReach:new Set(cell.transfers.map(t=>t.to)).size,discoveryCount:discoveries.length,
    independent:discoveries.filter(d=>d.independent).length,
    teamSuccess:people.filter(p=>p.mae<protocol.discoveryMAE).length/people.length,
    culturalDiversity:new Set(cell.transfers.map(t=>t.method).filter(Boolean)).size,
    meanDiscoveryGap:mean(discoveries.slice(1).map((d,i)=>d.round-discoveries[i].round)),
    trials:outcomes.length,deployed:accepted.length,validated:accepted.filter(a=>a.advantage>0).length,
    uses:implementations.length,reuse:implementations.length-new Set(implementations.map(t=>t.method)).size,
    borrowed:cell.proposals.filter(p=>p.usedMethod&&p.accepted).length,
    architectureChanges:tested.length,improved:tested.filter(a=>a.change>0).length,
    regressions:tested.filter(a=>a.change<0).length,architectureDelta:mean(tested.map(a=>a.change)),
    guestBatches:cell.batches,gainPerBatch:cell.batches?(start-end)/cell.batches:null,
    births:ledger.filter(e=>e.type==='BIRTH').length,inheritance:ledger.filter(e=>e.type==='REPRESENTATION_INHERITED').length,
    faults:ledger.filter(e=>e.type==='INSTRUMENT_PROGRAM_FAULT').length,ledger:cell.world.ledgerHead};
}
