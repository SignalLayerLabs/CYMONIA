import {writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {rng} from '../world/rng.js';
import {conceive,advancePregnancies} from '../world/reproduction.js';
import {appendEvent} from '../world/ledger.js';
import {observe,estimate,transmit,initInquiry} from '../world/inquiry.js';
import {start,step,assess,protocol,checkpoint,resume,law,mean,digest} from './experiment.mjs';
import {paired,summarize} from './statistics.mjs';

const directory=resolve(process.argv[2]||'test-results/singularity');
mkdirSync(join(directory,'report'),{recursive:true});
const seeds=[8081,12011,23497,38261,51199,64007,72173,95231];
const runs=[],interventions=[];

function birth(bytes){
  const cell=resume(bytes),{world,seed}=cell;
  appendEvent(world,'INTERVENTION','researcher',{operation:'induced birth and isolated gestation'});
  const [a,b]=['gestating','non_gestating'].map(role=>world.citizens.find(c=>c.alive&&c.body.reproductiveRole===role));
  if(!a||!b)return {missing:'No pair'};
  const pregnancy=conceive(world,a,b);
  world.clock.worldMinute=pregnancy.dueWorldMinute;
  const [child]=advancePregnancies(world,world.clock.worldMinute);
  if(!child)return {missing:'No birth'};
  if(!child.cognition.inquiry?.inheritedFrom)return {missing:'No representation'};
  const q=child.cognition.inquiry;
  if(child.knowledge.length||q.readings.length||q.reports.length||q.tool||q.prediction)throw Error('Parental evidence leaked');
  const truth=law(seed),random=rng('transfer/'+seed);
  const train=Array.from({length:12},()=>random()*2-1);
  const tests=Array.from({length:24},()=>random()*2-1);
  function trainChild(reset){
    const copy=structuredClone(world),infant=copy.citizens.at(-1);
    if(reset){
      appendEvent(copy,'INTERVENTION','researcher',{operation:'restore original basis'});
      delete infant.cognition.inquiry;
      initInquiry(infant);
    }
    const readings=[];
    for(const x of train)readings.push(observe(copy,infant,x,truth(x),estimate(infant,x)));
    const errors=tests.map(x=>Math.abs(estimate(infant,x)-truth(x)));
    return {readings,errors,mae:mean(errors)};
  }
  return {id:child.id,parents:child.parentIds,inheritedFrom:q.inheritedFrom,features:q.features,
    inherited:trainChild(false),control:trainChild(true)};
}

function checkReport(bytes,offset){
  const {world,seed}=resume(bytes),[sender,receiver]=world.citizens;
  appendEvent(world,'INTERVENTION','researcher',{operation:'contact and independent verification',offset});
  receiver.position={...sender.position};
  if(!sender.knownEntityIds.includes(receiver.id))sender.knownEntityIds.push(receiver.id);
  const x=.123456789,y=law(seed)(x);
  const reading=observe(world,sender,x,y+offset,estimate(sender,x));
  if(!transmit(world,sender,receiver,reading))throw Error('Failed to deliver controlled report');
  const q=receiver.cognition.inquiry;
  const before=q.sources[sender.id].trust;
  const replication=observe(world,receiver,x,y,estimate(receiver,x));
  return {reading,replication,before,after:q.sources[sender.id].trust,status:q.reports.at(-1).status};
}

for(const seed of seeds)for(const condition of ['E','F']){
  let cell=start(condition,seed);
  const scores=[];
  for(let round=1;round<=protocol.rounds;round++){
    step(cell);
    scores.push(assess(cell));
    if(round%protocol.checkpointEvery===0){
      const bytes=checkpoint(cell);
      writeFileSync(join(directory,condition+seed+'-'+round+'.json.gz'),gzipSync(bytes));
      cell=resume(bytes);
    }
  }
  const bytes=checkpoint(cell);
  const result=summarize(cell,scores);
  runs.push({...result,digest:digest(cell)});
  writeFileSync(join(directory,condition+seed+'-scores.json.gz'),gzipSync(JSON.stringify(scores)));
  if(condition==='F')interventions.push({seed,birth:birth(bytes),accurate:checkReport(bytes,0),biased:checkReport(bytes,.12)});
}
const contrast=paired(runs,'F','E');
writeFileSync(join(directory,'report','replication.json'),JSON.stringify({runs,contrast,interventions})+'\n');
console.log(JSON.stringify(contrast));
console.log(interventions.map(({seed,birth,accurate,biased})=>[seed,birth.inherited?.mae,birth.control?.mae,accurate.after,biased.after]));
