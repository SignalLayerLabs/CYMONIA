import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createSovereignGenesis,advanceWorldTo,appendEvent,verifyLedger} from '../world/index.js';
import {rng} from '../world/rng.js';
import {enableDevelopment,developmentSummary,reconstruct} from '../world/development.js';
import {initInquiry,observe,transmit,estimate,evaluate,refit,selectInput,propose,install} from '../world/inquiry.js';
import {execute} from './guest.mjs';

export const protocol=JSON.parse(readFileSync(new URL('./protocol.json',import.meta.url)));
export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const sample=(n,seed)=>{
  const random=rng(seed);
  return Array.from({length:n},()=>2*random()-1);
};

// The law and scoring probes are host-side. Neither enters the guest module
// graph or the agent's input. Each seed has one matched physical apparatus.
export function law(seed){
  const [a,b,c,d,e,f]=sample(6,'law/'+seed);
  return x=>.5+.04*a+.19*b*x+.17*c*x*x+.11*d*x*x*x+.07*e*Math.sin((3+f)*x);
}

export function start(condition,seed){
  if(!Object.hasOwn(protocol.conditions,condition))throw Error('Unknown treatment');
  const world=createSovereignGenesis({seed,realEpochMs:0});
  world.citizens.length=protocol.residents;
  world.cognitionQueue=world.cognitionQueue.filter(entry=>world.citizens.some(c=>c.id===entry.citizenId));
  appendEvent(world,'RESEARCH_COHORT_SELECTED','world',{ids:world.citizens.map(c=>c.id)});
  if(condition>='C')enableDevelopment(world);
  for(const c of world.citizens){
    if(condition!=='A')initInquiry(c);
    // Each unit of calibrated material is taken out of the mineral reserve.
    world.environment.naturalReservoirs.mineralKg--;
    world.objects.push({id:'instrument:'+c.id,kind:'instrument',condition:1,material:'stone',
      quantity:1,massPerUnitKg:1,position:{...c.position},holderId:c.id,properties:{}});
  }
  return {condition,seed,round:0,world,trace:[],proposals:[],transfers:[],batches:0};
}

export function checkpoint(cell){
  if(!verifyLedger(cell.world))throw Error('Ledger integrity failure');
  return JSON.stringify({digest:digest(cell),protocol:digest(protocol),cell});
}

export function resume(bytes){
  const saved=JSON.parse(bytes);
  if(saved.protocol!==digest(protocol)||saved.digest!==digest(saved.cell)||!verifyLedger(saved.cell.world))
    throw Error('Checkpoint integrity failure');
  return saved.cell;
}

function check(values,inputs){
  if(!Array.isArray(values)||values.length!==inputs.length||
    !values.every(v=>Number.isFinite(v)&&v>=0&&v<=1))throw Error('Invalid response model');
  return values;
}

function practice(cell,c,options){
  const {world,round,condition}=cell;
  const q=c.cognition.inquiry;
  // A proposal can be declined or fail its private validation split.
  const due=condition>='E'&&q.readings.length>=8&&
    round-(q.lastAttempt??0)>=4&&mean(q.errors)>.01*(1-c.psychology.curiosity);
  const item=due?propose(c,condition==='F'):null;
  if(item){
    item.round=round;
    item.incumbent=q.tool?.model??refit(c,q.features);
    item.counterfactual=refit(c,item.basis);
    item.alternative=refit(c,item.features);
    q.lastAttempt=round;
    cell.proposals.push(item);
  }
  const candidate=item?.accepted?item:q?.tool;
  let predictions,method=null;
  if(candidate){
    try{
      cell.batches++;
      predictions=check(execute(candidate.source,options),options);
      if(candidate===item)install(c,item);
      method=candidate.id;
    }catch(error){
      if(candidate===item)item.accepted=false;
      appendEvent(world,'INSTRUMENT_PROGRAM_FAULT',c.id,{id:candidate.id,error:error.message});
    }
  }
  if(item)appendEvent(world,'ALGORITHM_TRIAL',c.id,{id:item.id,parent:item.parent,
    accepted:item.accepted,features:item.features,revision:item.revision});
  const x=selectInput(c,options,condition==='B',predictions);
  const index=options.indexOf(x);
  const expected=predictions?.[index]??estimate(c,x,condition==='B');
  const confidence=q?.errors.length?1-mean(q.errors):.5;
  const object=world.objects.find(o=>o.id==='instrument:'+c.id);
  if(!object)throw Error('Missing instrument');
  const y=law(cell.seed)(x);
  object.properties={setting:x,response:y};
  object.temperatureC=10+30*y;
  const reading=q?observe(world,c,x,y,expected):null;
  if(!reading)appendEvent(world,'INSTRUMENT_OBSERVED',c.id,{x,y,expected});
  cell.trace.push({actor:c.id,round,minute:world.clock.worldMinute,x,y,expected,confidence,
    method:index===-1?null:method,settingSource:index===-1?'verification':'choice',reading:reading?.id??null,
    action:world.actions.find(a=>a.id===c.currentActionId)?.type??null});
}

// Exchange is addressed, selected by the sender and conditional on proximity.
// A report can be ignored, used with reduced weight, or physically checked.
function share(cell,c){
  const q=c.cognition.inquiry;
  const last=q.readings.at(-1);
  if(!last||c.psychology.socialDrive+c.psychology.empathy+Math.abs(last.error)<.85)return;
  const nearby=cell.world.citizens.filter(p=>p.alive&&p!==c&&p.cognition.inquiry&&
    c.knownEntityIds.includes(p.id)&&Math.hypot(p.position.x-c.position.x,p.position.y-c.position.y)<=12);
  if(!nearby.length)return;
  const affinity=p=>(c.relationships[p.id]?.trust||0)+
    (c.relationships[p.id]?.affection||0)-.12*cell.transfers.filter(t=>t.from===c.id&&t.to===p.id).length;
  const peer=nearby.sort((a,b)=>affinity(b)-affinity(a))[0];
  if(transmit(cell.world,c,peer,last))
    cell.transfers.push({from:c.id,to:peer.id,round:cell.round,reading:last.id,method:q.tool?.id??null});
}

export function step(cell){
  const {world,condition,seed}=cell;
  if(cell.round>=protocol.rounds)throw Error('Stopping rule reached');
  cell.round++;
  advanceWorldTo(world,cell.round*protocol.minutes*1000);
  for(const c of world.citizens)if(c.alive)
    practice(cell,c,sample(12,['practice',seed,c.id,cell.round].join('/')));
  if(condition>='D')for(const c of world.citizens)if(c.alive)share(cell,c);
}

const grid=Array.from({length:41},(_,i)=>i/20-1);
const loss=(xs,predict,truth)=>mean(xs.map(x=>Math.abs(predict(x)-truth(x))));
function skill(cell,c,tests,truth){
  const q=c.cognition.inquiry;
  // Assess a private copy. Scoring must never populate even a prediction cache.
  const model=q?.readings.length&&cell.condition>='C'?refit(c,q.features):null;
  let predict=x=>model?evaluate(model,x):estimate(c,x,cell.condition==='B');
  if(q?.tool){
    const inputs=[...tests,...grid];
    const predictions=check(execute(q.tool.source,inputs),inputs);
    const table=new Map(inputs.map((x,i)=>[x,predictions[i]]));
    predict=x=>table.get(x);
  }
  const error=loss(tests,predict,truth);
  const inverse=mean(tests.map(x=>{
    const goal=truth(x);
    const chosen=grid.reduce((a,b)=>Math.abs(predict(a)-goal)<Math.abs(predict(b)-goal)?a:b);
    return Math.abs(truth(chosen)-goal);
  }));
  const cases=cell.trace.filter(t=>t.actor===c.id);
  const recall=cases.filter(t=>t.round<=cell.round/2);
  const errors=cases.map(t=>Math.abs(t.y-t.expected));
  const episodes=c.cognition.development?.episodes||[];
  const memoryError=mean([...new Set(episodes.map(e=>e.type))].map(type=>{
    const episode=episodes.findLast(e=>e.type===type);
    return Math.abs(reconstruct(c,type,cell.world.clock.worldMinute).estimate-episode.actual);
  }));
  return {id:c.id,alive:c.alive,mae:error,inverse,retention:mean(recall.map(r=>Math.abs(
      (model?evaluate(model,r.x):estimate(c,r.x,true))-r.y))),
    planning:mean(errors),calibration:mean(cases.map((t,i)=>Math.abs(1-t.confidence-errors[i]))),
    adaptation:mean(errors.slice(0,6))-mean(errors.slice(-6)),memoryError,
    readings:q?.readings.length??0,heard:q?.reports.length??0,
    corroborated:q?.reports.filter(r=>r.status==='replicated').length??0,
    contradictions:q?.reports.filter(r=>r.status==='contradiction').length??0,
    development:developmentSummary(c)??null,features:q?.features??[],tool:q?.tool?.id??null};
}

// Blind paired replay. Fit the incumbent and replacement representations on
// identical information. The resident cannot observe the resulting difference.
export function assess(cell){
  const tests=sample(protocol.holdout,'holdout/'+cell.seed),truth=law(cell.seed);
  const people=cell.world.citizens.map(c=>skill(cell,c,tests,truth));
  const audits=[];
  for(const item of cell.proposals.filter(p=>p.round===cell.round)){
    const before=item.counterfactual,after=item.alternative;
    const oldError=loss(tests,x=>evaluate(before,x),truth);
    const newError=loss(tests,x=>evaluate(after,x),truth);
    const outputs=check(execute(item.source,tests),tests);
    const programError=mean(tests.map((x,i)=>Math.abs(outputs[i]-truth(x))));
    audits.push({id:item.id,oldError,newError,programError,
      change:oldError-newError,advantage:loss(tests,x=>evaluate(item.incumbent,x),truth)-programError});
  }
  return {round:cell.round,minute:cell.world.clock.worldMinute,people,audits,
    mae:mean(people.map(p=>p.mae)),inverse:mean(people.map(p=>p.inverse))};
}
