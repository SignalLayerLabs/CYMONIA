import {createSovereignGenesis} from './genesis.js';
import {appendEvent} from './ledger.js';
import {introduceCivilization} from './civilization.js';
import {learn,knowsEntity} from './epistemics.js';
import {resourceConceptId} from './perception.js';
import {recordMemory} from './memory.js';
import {queueCognition} from './cognition-queue.js';

export const SYSTEM_REPAIR_ID='2026-10-30-survival-deterioration';
export const SYSTEM_REPAIR_MESSAGE='100 abitanti reinseriti a causa di un bug di sistema: corretto il deterioramento irreversibile della salute e la gestione delle risorse esaurite.';

// Explicit incident authorization, restricted to the existing production world.
// New identities preserve permanent deaths, old bodies, history and world time.
export function applySystemRepair(world,authorization){
  if(authorization!==SYSTEM_REPAIR_ID||world.worldId!=='sovereign-20260915'||
    world.clock.worldMinute<1941000||world.systemRepairs?.[SYSTEM_REPAIR_ID])return false;
  const at=world.clock.worldMinute;
  const newcomers=createSovereignGenesis({seed:20261030,realEpochMs:0}).citizens;
  const massKg=newcomers.reduce((sum,c)=>sum+c.body.massKg,0);
  const reservoirs=world.environment.naturalReservoirs;
  if(!(reservoirs?.biomassKg>=massKg))throw new Error('system_repair_insufficient_biomass');
  for(let i=0;i<newcomers.length;i++){
    const c=newcomers[i];
    c.id=`repair:${SYSTEM_REPAIR_ID}:${String(i+1).padStart(3,'0')}`;
    if(world.citizens.some(old=>old.id===c.id))throw new Error('system_repair_identity_collision');
    c.kind='SYSTEM_RECOVERY';c.knownEntityIds=[c.id];
    c.birthWorldMinute=at-c.body.ageMinutes;
  }
  const event=appendEvent(world,'SYSTEM_POPULATION_REPAIR','system',{
    repairId:SYSTEM_REPAIR_ID,message:SYSTEM_REPAIR_MESSAGE,populationInserted:100,
    citizenIds:newcomers.map(c=>c.id),massKg,materialSource:'naturalReservoirs.biomassKg',
    reason:'system_bug',previousLivingPopulation:world.citizens.filter(c=>c.alive).length,
  },[],at);
  reservoirs.biomassKg-=massKg;
  for(const c of newcomers){
    c.provenance={type:'SYSTEM_REPAIR',repairId:SYSTEM_REPAIR_ID,eventId:event.id,worldMinute:at};
    world.citizens.push(c);queueCognition(world,c,'arrival',.6,at,event.id);
  }
  world.systemRepairs??={};
  world.systemRepairs[SYSTEM_REPAIR_ID]={eventId:event.id,worldMinute:at,message:SYSTEM_REPAIR_MESSAGE,populationInserted:100};
  return true;
}

export const HUMAN_SYSTEM_REPAIR_ID='2026-10-30-github-survival-recovery';
const PRE_FIX_DEATH_CUTOFF=1942898;

// Exceptional operator-authorized correction of pre-fix GitHub avatar deaths.
// Retain citizen/external IDs so existing D1 identity links remain valid.
export function applyHumanSystemRepair(world,authorization){
  if(authorization!==HUMAN_SYSTEM_REPAIR_ID||world.worldId!=='sovereign-20260915'||
    world.clock.worldMinute<PRE_FIX_DEATH_CUTOFF||world.systemRepairs?.[HUMAN_SYSTEM_REPAIR_ID])return false;
  const citizens=world.citizens.filter(c=>c.kind==='HUMAN_LINKED'&&!c.alive&&
    Number.isFinite(c.deathWorldMinute)&&c.deathWorldMinute<=PRE_FIX_DEATH_CUTOFF);
  const message=`${citizens.length} abitanti collegati a GitHub reinseriti a causa di un bug di sistema. Identità e collegamenti GitHub preservati; decessi precedenti conservati nel registro dell’intervento.`;
  return restoreIncidentCitizens(world,citizens,HUMAN_SYSTEM_REPAIR_ID,message);
}

export const SHORE_REPAIR_ID='2026-12-18-blocked-shore';

// Only the documented incident in the existing world. Repeated survival
// escapes directly before an unstarted sleep identify the recursive plan.
export function applyShoreRepair(world,authorization){
  const at=world.clock.worldMinute;
  if(authorization!==SHORE_REPAIR_ID||world.worldId!=='sovereign-20260915'||
    at<1991407||at>1994000||world.systemRepairs?.[SHORE_REPAIR_ID])return false;
  const citizens=world.citizens.filter(c=>{
    if(c.alive||!(c.deathWorldMinute>1991407&&c.deathWorldMinute<=at)||
      c.body.health>0||c.body.hydration>=15||c.body.sleepPressure<95)return false;
    const plan=c.plans?.at(-1);
    if(!plan||plan.cursor<2||plan.actions[plan.cursor+1]?.type!=='SLEEP')return false;
    return plan.actions.slice(plan.cursor-2,plan.cursor+1).every(a=>
      a.type==='MOVE'&&a.purpose==='survival'&&!a.targetId);
  });
  const message=`${citizens.length} abitanti reinseriti a causa di un bug di sistema che impediva di raggiungere la riva e soddisfare i bisogni vitali. Identità e storico conservati.`;
  return restoreIncidentCitizens(world,citizens,SHORE_REPAIR_ID,message);
}

function restoreIncidentCitizens(world,citizens,repairId,message,reason='system_bug'){
  const massKg=citizens.reduce((sum,c)=>sum+c.body.massKg,0);
  const reservoirs=world.environment.naturalReservoirs;
  if(!(reservoirs?.biomassKg>=massKg))throw new Error('human_system_repair_insufficient_biomass');
  const at=world.clock.worldMinute;
  const previousDeaths=citizens.map(c=>({citizenId:c.id,deathWorldMinute:c.deathWorldMinute}));
  const event=appendEvent(world,'SYSTEM_POPULATION_REPAIR','system',{
    repairId,message,populationRestored:citizens.length,
    citizenIds:citizens.map(c=>c.id),previousDeaths,massKg,
    materialSource:'naturalReservoirs.biomassKg',reason,
  },[],at);
  reservoirs.biomassKg-=massKg;
  for(const c of citizens){
    c.systemRecovery={repairId,eventId:event.id,worldMinute:at,previousDeathWorldMinute:c.deathWorldMinute};
    c.alive=true;c.deathWorldMinute=null;c.currentActionId=null;c.activeGoal=null;
    c.body={...c.body,alive:true,health:100,hydration:95,calories:95,sleepPressure:10,
      temperatureC:36.6,injuries:[],diseases:[],pregnancy:null,exposure:null};
    for(const plan of c.plans||[])if(plan.status==='active')plan.status='cancelled';
    for(const action of world.actions)if(action.actorId===c.id&&action.status==='active')action.status='cancelled';
    c.cognition.pending=true;c.cognition.reason='system_recovery';
    queueCognition(world,c,'arrival',.6,at,event.id);
  }
  world.systemRepairs??={};
  world.systemRepairs[repairId]={eventId:event.id,worldMinute:at,message,populationRestored:citizens.length,previousDeaths};
  return true;
}

export const RETURN_ID='2026-12-22-population-return';
const CENSUS=2104135;

// Anonymous, identical stacks share one physical location and one perception
// concept. Preserve all named deposits, custom fields and quantities.
function provision(world){
  const stacks=new Map(),deposits=[];
  for(const d of world.resourceDeposits){
    if(d.id==null&&Object.keys(d).every(k=>['type','quantity','position'].includes(k))&&
      typeof d.type==='string'&&Number.isFinite(d.quantity)&&d.quantity>=0){
      const key=JSON.stringify([d.type,d.position]);
      if(stacks.has(key)){stacks.get(key).quantity+=d.quantity;continue;}
      stacks.set(key,d);
      d.id='return:stack:'+deposits.length;
    }
    deposits.push(d);
  }
  world.resourceDeposits=deposits;
  const added=[];
  function place(type,x,y,kg,renewPerDay,reservoir){
    const stocks=world.environment.naturalReservoirs;
    const quantity=Math.min(kg,Math.max(0,stocks[reservoir]||0));
    if(!quantity)return;
    stocks[reservoir]-=quantity;
    const d={id:'return:'+type+':'+x+':'+y,type,position:{x,y},quantity,renewPerDay,accessDifficulty:.15};
    deposits.push(d);
    added.push(d.id);
  }
  const missing=type=>!deposits.some(d=>d.type===type&&d.quantity>=1);
  if(missing('food'))for(const x of [40,50,60])place('food',x,48,1800,120,'biomassKg');
  if(missing('water'))place('water',44,48,3000,350,'waterKg');
  if(missing('timber'))place('timber',61,54,3000,18,'biomassKg');
  if(missing('stone'))place('stone',36,61,3000,0,'mineralKg');
  if(missing('clay'))place('clay',43,53,1500,.2,'mineralKg');
  if(missing('ore'))place('ore',32,31,1500,0,'mineralKg');
  return added;
}

export function applyReturn(world,authorization){
  const at=world.clock.worldMinute;
  if(authorization!==RETURN_ID||world.worldId!=='sovereign-20260915'||
    at<CENSUS||world.systemRepairs?.[RETURN_ID])return false;
  const people=world.citizens.filter(c=>!c.alive&&Number.isFinite(c.deathWorldMinute)&&c.deathWorldMinute<=CENSUS);
  if(!people.length)return false;
  const causes=new Map();
  for(const o of world.objects){
    const p=o.provenance;
    if(p?.type==='CORPSE'&&p.cause)causes.set(p.citizenId+'@'+p.deathWorldMinute,p.cause);
  }
  for(const e of world.ledger)if(e.type==='DEATH'&&e.payload.cause)
    causes.set(e.actorId+'@'+e.worldMinute,e.payload.cause);
  const memories=people.map(c=>{
    const deathMinute=c.deathWorldMinute,{calories,hydration,sleepPressure}=c.body;
    const cause=(c.lastDeath?.at===deathMinute&&c.lastDeath.cause)||causes.get(c.id+'@'+deathMinute)||'unknown';
    return {deathMinute,returnMinute:at,cause,conditions:{calories,hydration,sleepPressure}};
  });
  const message=people.length+' residents returned to life after the population collapse. Their recorded deaths and identities are preserved.';
  restoreIncidentCitizens(world,people,RETURN_ID,message,'population_collapse');
  const repair=world.systemRepairs[RETURN_ID];
  const deposits=provision(world);
  introduceCivilization(world);
  const returned={population:people.length,minute:at,eventId:repair.eventId,deposits,
    knownCauses:memories.filter(m=>m.cause!=='unknown').length,
    emptyCalories:memories.filter(m=>m.conditions.calories===0).length};
  world.runtime.lifeArchive.returned=returned;
  const sources=world.resourceDeposits.filter(d=>d.type==='food'||d.type==='water'||deposits.includes(d.id));
  for(const [i,c] of people.entries()){
    const memory=memories[i];
    c.cognition.life??={since:at,initialHealth:c.body.health};
    c.cognition.life.returned=memory;
    c.systemRecovery.returned=memory;
    const source={kind:'population_return',eventId:repair.eventId};
    recordMemory(c,{kind:'autobiographical',content:{event:'I died and was brought back to life.',...memory},
      source,confidence:1,salience:1,worldMinute:at});
    learn(c,'life:returned',source,1,at);
    for(const d of sources){
      learn(c,resourceConceptId(d),{...source,entityId:d.id,position:d.position,type:d.type},1,at);
      if(!knowsEntity(c,d.id))c.knownEntityIds.push(d.id);
    }
  }
  return true;
}
