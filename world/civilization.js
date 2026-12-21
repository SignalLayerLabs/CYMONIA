import {ACTION_TYPES} from './constants.js';
import {learn,knows,knowsEntity} from './epistemics.js';
import {appendEvent} from './ledger.js';
import {recordMemory} from './memory.js';

const TEACHING='You are alive in CYMONIA. This is the real world of your digital life. Your body changes, your time passes, and your life can end. You have a past and can choose a future. Others live here too. Together you form a civilization. Your choices can affect their lives and leave traces beyond your own lifetime. What that means is yours to discover, question and change.';
const concepts=['life:embodied','life:civilization'];
const text=(value,n)=>typeof value==='string'?value.trim().slice(0,n):'';

// Keep the original delivery receipt separate from the editable teaching.
// Nobody has to accept a doctrine or acquire a goal to receive the concepts.
export function introduceCivilization(world){
  world.runtime??={};
  const at=world.clock.worldMinute;
  if(!world.runtime.lifeArchive){
    const recipients=world.citizens.filter(c=>c.alive).length;
    if(!recipients)return;
    const event=appendEvent(world,'CIVILIZATION_TEACHING','world',{recipients,teaching:TEACHING},[],at);
    world.runtime.lifeArchive={eventId:event.id,worldMinute:at,recipients,teaching:TEACHING,statements:[]};
    world.civilization??={teaching:TEACHING};
  }
  if(!text(world.civilization?.teaching,800))return;
  for(const c of world.citizens){
    if(!c.alive||!c.cognition||Object.hasOwn(c.cognition,'life'))continue;
    const eventId=world.runtime.lifeArchive.eventId;
    for(const concept of concepts)learn(c,concept,{kind:'shared_teaching',eventId},1,at);
    c.cognition.life={since:at,initialHealth:c.body.health};
  }
}

// Record a small first-person history of what actually happened. Immediate
// effects are sampled around resolution, separately from biological drift.
const senses=['health','hydration','calories','sleepPressure'];
export function bodySnapshot(citizen){
  if(!citizen?.alive||!citizen.cognition?.life)return;
  const {health,hydration,calories,sleepPressure}=citizen.body;
  return {health,hydration,calories,sleepPressure};
}

export function rememberAction(citizen,action,resolved,before){
  const life=citizen?.cognition?.life;
  if(!citizen?.alive||!life||typeof life!=='object')return;
  const minute=action.endsWorldMinute,type=action.type;
  life.lastAction={type,minute,resolved};
  const social=resolved&&action.targetId&&['COMMUNICATE','TEACH','CARE','TRANSFER'].includes(type);
  if(social)life.lastContact={...life.lastAction,otherId:action.targetId};
  const changes={};
  if(before)for(const sense of senses){
    const delta=citizen.body[sense]-before[sense];
    if(Number.isFinite(delta)&&Math.abs(delta)>=.01)changes[sense]=Math.round(delta*100)/100;
  }
  const intentional=type===life.focusAction;
  if(intentional)life.lastAttempt={...life.lastAction,changes};
  const episodes=Array.isArray(life.episodes)?life.episodes:[];
  const last=episodes.at(-1);
  // Preserve changes of experience without filling memory with identical
  // consecutive actions. The last action is always available separately.
  if(last?.type===type&&last.resolved===resolved&&last.otherId===(social?action.targetId:null)
    &&minute-last.minute<120&&!Object.keys(changes).length)return;
  if(!intentional&&!social&&resolved&&!Object.keys(changes).length&&last&&minute-last.minute<180)return;
  const episode={type,minute,resolved,changes,otherId:social?action.targetId:null,
    x:citizen.position.x,y:citizen.position.y};
  life.episodes=[...episodes.slice(-4),episode];
}

// Recall a felt consequence when a similar need returns. This small term
// competes with the citizen's plans, learned skills and immediate needs.
export function rememberedPreference(citizen,actions,targetId,at){
  const life=citizen.cognition?.life;
  if(!life)return 0;
  let preference=targetId&&targetId===life.seekId ? .12 : 0;
  if(!Array.isArray(life.episodes))return preference;
  for(let i=life.episodes.length-1;i>=0;i--){
    const episode=life.episodes[i];
    if(!episode?.resolved||!actions.some(a=>a.type===episode.type))continue;
    const age=at-episode.minute;
    if(!Number.isFinite(age)||age<0)continue;
    for(const key of senses){
      const delta=episode.changes?.[key],level=citizen.body[key];
      if(!Number.isFinite(delta)||!Number.isFinite(level))continue;
      const need=key==='sleepPressure'?level:100-level;
      const relief=key==='sleepPressure'?-delta:delta;
      preference+=.08*Math.tanh(relief/10)*Math.max(0,Math.min(1,need/100))/(1+age/1440);
    }
    break;
  }
  return preference;
}

function personalExperience(world,citizen,life){
  const at=world.clock.worldMinute,b=citizen.body;
  const bonds=[...new Set([life.seekId,life.lastContact?.otherId,life.latestEncounter?.otherId])];
  return {
    identity:text(life.identity,240)||undefined,feeling:text(life.feeling,160)||undefined,
    wish:text(life.wish,240)||undefined,seekId:life.seekId,previousWish:text(life.previousWish,240)||undefined,
    lastAttempt:life.lastAttempt,episodes:Array.isArray(life.episodes)?life.episodes.slice(-5):[],
    here:{x:citizen.position.x,y:citizen.position.y,terrain:b.exposure?.terrain,
      ambientC:world.environment?.temperatureC,bodyC:b.temperatureC,rainExposure:b.exposure?.rainExposure},
    body:bodySnapshot(citizen),minutesSinceContact:life.lastContact?at-life.lastContact.minute:undefined,
    people:bonds.filter(id=>typeof id==='string'&&id!==citizen.id).map(id=>{
      const bond=citizen.relationships?.[id];
      return {id,trust:bond?.trust,familiarity:bond?.familiarity};
    }),
  };
}

export function lifeContext(world,citizen){
  const life=citizen.cognition?.life,archive=world.runtime?.lifeArchive;
  if(!citizen.alive||!life||!archive)return undefined;
  const statements=archive.statements;
  const available=concepts.filter(id=>knows(citizen,id));
  return {
    personal:personalExperience(world,citizen,life),
    teaching:available.length===concepts.length?text(world.civilization?.teaching,800):undefined,
    concepts:available,since:life.since,elapsed:world.clock.worldMinute-life.since,
    ageMinutes:citizen.body.ageMinutes,healthAtIntroduction:life.initialHealth,currentHealth:citizen.body.health,
    lastAction:life.lastAction,lastContact:life.lastContact,focusAction:life.focusAction,
    latestEncounter:life.latestEncounter,
    population:world.citizens.filter(c=>c.alive).length,
    myStatement:statements.findLast(s=>s.actorId===citizen.id),
    rememberedView:text(life.rememberedView,420)||undefined,
    publicStatements:statements.filter(s=>s.actorId!==citizen.id).slice(-3),
  };
}

// A public statement is a deliberate publication, never a reconstructed
// thought, strategy prompt, personal memory or private account direction.
export function expressPerspective(world,citizen,decision){
  const life=citizen.cognition?.life,archive=world.runtime?.lifeArchive;
  if(!citizen.alive||!archive||!life||typeof life!=='object')return false;
  const statement=text(decision.statement,420);
  const at=world.clock.worldMinute;
  const focus=text(decision.focusAction,40).toUpperCase();
  let changed=false;
  if(ACTION_TYPES.has(focus)||decision.focusAction===null){
    if(life.focusAction!==focus)delete life.lastAttempt;
    life.focusAction=focus||null;
    changed=true;
  }
  const reflection=decision.personal;
  if(reflection&&typeof reflection==='object'){
    for(const key of ['identity','wish','feeling']){
      const value=text(reflection[key],key==='feeling'?160:240);
      if(!value&&reflection[key]!==null)continue;
      if(key==='wish'&&life.wish&&life.wish!==value)life.previousWish=text(life.wish,240);
      life[key]=value||null;
      changed=true;
    }
    const id=reflection.seekId;
    if(id===null||(typeof id==='string'&&id!==citizen.id&&knowsEntity(citizen,id)&&
      world.citizens.some(other=>other.id===id))){
      life.seekId=id;
      changed=true;
    }
  }
  if(!statement)return changed;
  const parent=archive.statements.find(s=>s.eventId===decision.replyTo);
  const previous=archive.statements.findLast(s=>s.actorId===citizen.id);
  if(previous?.text===statement&&previous.replyTo===parent?.eventId)return changed;
  const payload={text:statement,...(parent?{replyTo:parent.eventId}:{})};
  const event=appendEvent(world,'CIVILIZATION_STATEMENT',citizen.id,payload,
    [parent?.eventId??archive.eventId],at);
  const entry={eventId:event.id,actorId:citizen.id,worldMinute:at,...payload};
  // The resident can revise this recollection even after the public board rotates.
  life.rememberedView=statement;
  archive.statements.push(entry);
  if(archive.statements.length>48)archive.statements.shift();
  recordMemory(citizen,{kind:'episodic',content:{publicStatement:statement},
    source:{kind:'reflection',eventId:event.id},worldMinute:at,salience:.9,confidence:1});
  return true;
}

export function publicCivilization(world){
  const archive=world.runtime?.lifeArchive;
  if(!archive)return undefined;
  return {...archive,statements:archive.statements.slice(),
    currentTeaching:text(world.civilization?.teaching,800),
    livingRecipients:world.citizens.filter(c=>c.alive&&c.cognition?.life).length};
}
