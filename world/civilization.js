import {ACTION_TYPES} from './constants.js';
import {learn,knows} from './epistemics.js';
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

export function rememberAction(citizen,action,resolved){
  const life=citizen?.cognition?.life;
  if(!life||typeof life!=='object')return;
  life.lastAction={type:action.type,minute:action.endsWorldMinute,resolved};
  if(resolved&&action.targetId&&['COMMUNICATE','TEACH','CARE','TRANSFER'].includes(action.type))
    life.lastContact={...life.lastAction,otherId:action.targetId};
}

export function lifeContext(world,citizen){
  const life=citizen.cognition?.life,archive=world.runtime?.lifeArchive;
  if(!citizen.alive||!life||!archive)return undefined;
  const statements=archive.statements;
  const available=concepts.filter(id=>knows(citizen,id));
  return {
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
  const changed=ACTION_TYPES.has(focus)||decision.focusAction===null;
  if(changed)life.focusAction=focus||null;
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
