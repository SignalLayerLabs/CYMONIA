import {developmentSummary} from './development.js';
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

function validDestination(point){
  return Number.isFinite(point?.x)&&point.x>=1&&point.x<=99&&
    Number.isFinite(point.y)&&point.y>=1&&point.y<=99;
}

export function chosenJourney(citizen){
  const journey=citizen.cognition?.life?.journey;
  if(validDestination(journey)&&text(journey.question,180))return journey;
}

// These are sightings, not a query for the present state of a distant place.
// Give different kinds of evidence room even in a crowded settlement.
function landmarks(citizen,at,hereOnly=false){
  const evidence=Object.entries(citizen.spatialMemory?.entities??{})
    .filter(([,e])=>Number.isFinite(e?.worldMinute)&&e.worldMinute<=at&&
      (!hereOnly||e.worldMinute===at)&&Number.isFinite(e.position?.x)&&Number.isFinite(e.position.y))
    .sort(([,a],[,b])=>b.worldMinute-a.worldMinute);
  const items=[],kinds=new Set();
  for(const [id,e] of evidence){
    if(kinds.has(e.kind))continue;
    kinds.add(e.kind);
    items.push({id:id.slice(0,120),kind:text(e.kind,32),x:e.position.x,y:e.position.y,minute:e.worldMinute});
    if(items.length===5)break;
  }
  return items;
}

function waypoint(citizen,minute){
  return {minute,x:citizen.position.x,y:citizen.position.y,body:bodySnapshot(citizen),
    knownEntities:citizen.knownEntityIds.length};
}

function explorationContext(citizen,life,at){
  // Read the existing 10x10 visit map only when assembling a deliberation.
  // Candidates contain coordinates alone. Terrain and contents remain unknown.
  const unvisited=[],map=citizen.explorationMap||{},here=citizen.position;
  for(let i=0;i<100;i++){
    const x=i%10,y=Math.floor(i/10);
    if(!(map[x+':'+y]?.visits>0))unvisited.push({x:x*10+5,y:y*10+5});
  }
  const distance=p=>Math.hypot(p.x-here.x,p.y-here.y);
  unvisited.sort((a,b)=>distance(a)-distance(b));
  return {visitedCells:100-unvisited.length,frontiers:unvisited.slice(0,4),
    places:Array.isArray(life.places)?life.places.slice(-4):[],
    landmarks:landmarks(citizen,at),journey:chosenJourney(citizen),lastJourney:life.lastJourney};
}

export function rememberAction(citizen,action,resolved,before){
  const life=citizen?.cognition?.life;
  if(!citizen?.alive||!life||typeof life!=='object')return;
  const minute=action.endsWorldMinute,type=action.type;
  life.lastAction={type,minute,resolved};
  const journey=chosenJourney(citizen);
  if(journey&&resolved&&(type==='MOVE'||type==='OBSERVE')&&minute>=journey.departure?.minute&&
    Math.hypot(citizen.position.x-journey.x,citizen.position.y-journey.y)<=4){
    // Record a nearby arrival even if a building displaced the exact endpoint.
    // The resident alone can decide whether this answers their question.
    life.lastJourney={...journey,arrival:waypoint(citizen,minute),sightings:landmarks(citizen,minute,true)};
    delete life.journey;
  }
  const social=resolved&&action.targetId&&['COMMUNICATE','TEACH','CARE','TRANSFER'].includes(type);
  if(social)life.lastContact={...life.lastAction,otherId:action.targetId};
  const changes={};
  if(before)for(const sense of senses){
    const delta=citizen.body[sense]-before[sense];
    if(Number.isFinite(delta)&&Math.abs(delta)>=.01)changes[sense]=Math.round(delta*100)/100;
  }
  // Failed targets lose priority temporarily. New success replaces the
  // evidence immediately, including when a previously empty source recovers.
  const lessons=Array.isArray(life.lessons)?life.lessons:[];
  const targetId=action.targetId??null;
  const matches=l=>l?.type===type&&l.targetId===targetId;
  if(!resolved||lessons.some(matches)){
    const prior=lessons.find(matches);
    const lesson={type,targetId,minute,failed:!resolved,attempts:(prior?.attempts||0)+1};
    life.lessons=[...lessons.filter(l=>!matches(l)).slice(-7),lesson];
  }
  if(resolved&&Object.keys(changes).length){
    // Remember one consequence per vicinity. Repeating an activity in the
    // same spot should not displace every other remembered location.
    const {x,y}=citizen.position;
    const places=Array.isArray(life.places)?life.places.slice(-4):[];
    life.places=[...places.filter(p=>Math.hypot(x-p?.x,y-p?.y)>4).slice(-3),
      {x,y,minute,type,changes}];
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

function bodilyPreference(citizen,memory,at){
  const age=at-memory.minute;
  if(!Number.isFinite(age)||age<0)return 0;
  let preference=0;
  for(const key of senses){
    const delta=memory.changes?.[key],level=citizen.body[key];
    if(!Number.isFinite(delta)||!Number.isFinite(level))continue;
    const need=key==='sleepPressure'?level:100-level;
    const relief=key==='sleepPressure'?-delta:delta;
    preference+=.08*Math.tanh(relief/10)*Math.max(0,Math.min(1,need/100))/(1+age/1440);
  }
  return preference;
}

export function recentFailure(citizen,type,targetId,at){
  const lessons=citizen.cognition?.life?.lessons;
  if(!Array.isArray(lessons))return 0;
  const l=lessons.find(item=>item?.type===type&&item.targetId===(targetId??null));
  if(!l?.failed||!Number.isFinite(l.minute)||l.minute>at)return 0;
  return 1/(1+(at-l.minute)/Math.min(1440,120*l.attempts));
}

// A place is weaker evidence than repeating the activity itself. Do not
// count the same episode twice or assume that a remembered benefit persists.
export function rememberedPreference(citizen,actions,targetId,at){
  const life=citizen.cognition?.life;
  if(!life)return 0;
  let preference=targetId&&targetId===life.seekId ? .12 : 0;
  const episodes=Array.isArray(life.episodes)?life.episodes:[];
  for(const action of actions){
    const target=action.targetId??targetId;
    if(target)preference-=.2*recentFailure(citizen,action.type,target,at);
  }
  let recalled;
  for(let i=episodes.length-1;i>=0;i--){
    const episode=episodes[i];
    if(!episode?.resolved||episode.minute>at||!actions.some(a=>a.type===episode.type))continue;
    preference+=bodilyPreference(citizen,episode,at);
    recalled=episode;
    break;
  }
  const target=actions[0]?.targetPosition;
  if(target&&Array.isArray(life.places)){
    for(let i=life.places.length-1;i>=Math.max(0,life.places.length-4);i--){
      const place=life.places[i];
      if(!(Math.hypot(place?.x-target.x,place?.y-target.y)<=4))continue;
      if(place.minute!==recalled?.minute||place.type!==recalled?.type)
        preference+=.6*bodilyPreference(citizen,place,at);
      break;
    }
  }
  return preference;
}

function personalExperience(world,citizen,life){
  const at=world.clock.worldMinute,b=citizen.body;
  const bonds=[...new Set([life.seekId,life.lastContact?.otherId,life.latestEncounter?.otherId])];
  return {
    development:developmentSummary(citizen),returned:life.returned,lessons:Array.isArray(life.lessons)?life.lessons.slice(-8):[],
    exploration:explorationContext(citizen,life,at),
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
    const journey=reflection.journey;
    if(journey===null){
      delete life.journey;
      changed=true;
    }else if(validDestination(journey)&&text(journey.question,180)){
      life.journey={x:journey.x,y:journey.y,question:text(journey.question,180),
        expectation:text(journey.expectation,180),departure:waypoint(citizen,at)};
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
  const living=world.citizens.filter(c=>c.alive&&c.cognition?.life);
  const exploration={pursuing:0,returned:0};
  for(const c of living){
    if(chosenJourney(c))exploration.pursuing++;
    if(c.cognition.life.lastJourney?.arrival)exploration.returned++;
  }
  const active=living.filter(c=>c.cognition.development?.version===1);
  const observedActions=active.reduce((count,c)=>count+(Number(c.cognition.development.experience)||0),0);
  return {...archive,statements:archive.statements.slice(),
    ...(active.length?{development:{residents:active.length,observedActions}}:{}),
    currentTeaching:text(world.civilization?.teaching,800),
    livingRecipients:living.length,exploration};
}
