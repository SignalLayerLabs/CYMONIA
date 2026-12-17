import {holderCandidates,temporaryShelters} from './decision-objects.js';
import {appendEvent} from './ledger.js';
import {stableId} from './rng.js';
import {strongestGrievance} from './destruction.js';
import {knows,knowsEntity} from './epistemics.js';
import {validatePhysicalOperations} from './physical-operations.js';
import {objectMass,transformMaterials} from './materials.js';
import {WORKSHOP_SOURCE_LIMIT,compileWorkshopJavaScript,workshopPaths,workshopInstructions} from './workshop-javascript.js';

const ALLOWED_STEPS=new Set(['OBSERVE','REST','GATHER','CARE','COMMUNICATE','TRANSFER','EXPERIMENT','PICKUP','DROP','REPAIR','DISMANTLE','DESTROY','BUILD','DRINK','EAT']);
const ALLOWED_SELECTORS=new Set(['self','nearest_known_resource','nearest_known_structure','nearest_damaged_structure','nearest_known_citizen','grievance_actor','loose_known_object','held_object','known_project','new_project','last_salvage','last_pickup','last_output']);
const ALLOWED_TRIGGERS=new Set(['always','resource_known','high_sleep','low_hydration','low_calories','rain','damaged_structure','grievance','loose_object','near_citizen','open_project','known_structure','held_material']);
const clamp=(v,a,b)=>Math.max(a,Math.min(b,Number(v)||0));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

export function ensurePrograms(citizen){
  citizen.programs??=[];
  if(citizen.programs.length>16)citizen.programs=citizen.programs.slice(-16);
  return citizen.programs;
}
function cleanStep(raw={}){
  const type=String(raw.type||'OBSERVE').toUpperCase();
  return {
    type:ALLOWED_STEPS.has(type)?type:'OBSERVE',
    ...(type==='EXPERIMENT'&&raw.operations!==undefined?{operations:validatePhysicalOperations(raw.operations).ok?structuredClone(raw.operations):[{primitive:'invalid',target:0}]}:{}),
    selector:ALLOWED_SELECTORS.has(raw.selector)?raw.selector:'self',
    ...(raw.optional===true?{optional:true}:{}),
    ...(['DESTROY','DISMANTLE'].includes(type)&&Number(raw.attempts)>1
      ?{attempts:Math.round(clamp(raw.attempts,1,4))}:{}),
    resourceType:['water','food','timber','stone','clay','ore'].includes(raw.resourceType)?raw.resourceType:null,
    signal:['attention','danger','need','point','accept','reject'].includes(raw.signal)?raw.signal:'attention',
  };
}
export function sanitizeProgramSpec(raw={}){
  const triggerKind=ALLOWED_TRIGGERS.has(raw?.trigger?.kind)?raw.trigger.kind:'always';
  return {
    name:String(raw.name||'routine').slice(0,48),
    ...(raw.binding==='live'?{binding:'live'}:{}),
    trigger:{kind:triggerKind,threshold:clamp(raw?.trigger?.threshold??.5,0,1)},
    cooldownMinutes:Math.round(clamp(raw.cooldownMinutes||120,30,1440)),
    steps:(Array.isArray(raw.steps)?raw.steps:[]).slice(0,6).map(cleanStep),
    sourceFamily:raw.sourceFamily?String(raw.sourceFamily).slice(0,32):null,
    ...(raw.sourcePlanId?{sourcePlanId:String(raw.sourcePlanId).slice(0,128)}:{})
  };
}
export function validateProgramSpec(spec){
  if(!spec||typeof spec!=='object'||!Array.isArray(spec.steps)||!spec.steps.length)return {ok:false,reason:'program_steps_required'};
  if(!ALLOWED_TRIGGERS.has(spec.trigger?.kind))return {ok:false,reason:'program_trigger_invalid'};
  let producesSalvage=false,producesPickup=false,producesOutput=false;
  for(const step of spec.steps){
    if(step.operations){const v=validatePhysicalOperations(step.operations);if(!v.ok)return v;if(step.type!=='EXPERIMENT'||!['held_object','last_pickup','last_output'].includes(step.selector))return {ok:false,reason:'physical_program_selector_invalid'};}
    if(!ALLOWED_STEPS.has(step.type))return {ok:false,reason:`program_step_invalid:${step.type}`};
    if(step.type==='DRINK'&&(step.selector!=='nearest_known_resource'||step.resourceType!=='water'))return {ok:false,reason:'program_water_target_required'};
    if(step.type==='EAT'&&(step.selector!=='nearest_known_resource'||step.resourceType!=='food'))return {ok:false,reason:'program_food_target_required'};
    if(!ALLOWED_SELECTORS.has(step.selector))return {ok:false,reason:`program_selector_invalid:${step.selector}`};
    if(step.selector==='last_salvage'&&(!producesSalvage||step.type!=='PICKUP'))return {ok:false,reason:'program_salvage_unbound'};
    if(step.selector==='last_pickup'&&(!producesPickup||step.type!=='EXPERIMENT'))return {ok:false,reason:'program_pickup_unbound'};
    if(step.selector==='last_output'&&(!producesOutput||step.type!=='EXPERIMENT'))return {ok:false,reason:'program_output_unbound'};
    if(step.selector==='new_project'&&step.type!=='BUILD')return {ok:false,reason:'program_construction_selector_invalid'};
    if(['last_salvage','last_pickup','last_output','new_project'].includes(step.selector)&&spec.binding!=='live')return {ok:false,reason:'program_live_binding_required'};
    producesSalvage||=['DISMANTLE','DESTROY'].includes(step.type);
    producesPickup||=step.type==='PICKUP';
    producesOutput||=Boolean(step.operations);
  }
  return {ok:true};
}
export function createCitizenProgram(world,citizen,raw,at=world.clock.worldMinute,source='self'){
  if(raw?.binding==='live'){
    if(raw.trigger&&!ALLOWED_TRIGGERS.has(raw.trigger.kind))throw new Error('program_trigger_invalid');
    if(!Array.isArray(raw.steps)||raw.steps.length>6)throw new Error('program_steps_invalid');
    if(raw.steps.some(step=>!ALLOWED_STEPS.has(String(step?.type||'').toUpperCase())||!ALLOWED_SELECTORS.has(step?.selector)))
      throw new Error('program_instruction_invalid');
  }
  const spec=sanitizeProgramSpec(raw),validation=validateProgramSpec(spec);
  if(!validation.ok)throw new Error(validation.reason);
  const programs=ensurePrograms(citizen);
  if(spec.sourceFamily&&programs.some(p=>p.sourceFamily===spec.sourceFamily&&p.enabled!==false))return programs.find(p=>p.sourceFamily===spec.sourceFamily&&p.enabled!==false);
  const program={id:stableId('program',citizen.id,programs.length,at,spec.name),...spec,source,enabled:true,createdWorldMinute:at,lastRunWorldMinute:null,runCount:0};
  programs.push(program);
  if(programs.length>16)programs.splice(0,programs.length-16);
  appendEvent(world,'PROGRAM_CREATED',citizen.id,{programId:program.id,name:program.name,trigger:program.trigger,stepTypes:program.steps.map(s=>s.type),source,...(program.sourcePlanId?{sourcePlanId:program.sourcePlanId}:{})},[],at);
  return program;
}
const known=knowsEntity;
function nearest(items,citizen,posOf=x=>x.position){
  return items.filter(Boolean).sort((a,b)=>dist(citizen.position,posOf(a))-dist(citizen.position,posOf(b)))[0]||null;
}
function resolveSelector(world,citizen,step,at){
  if(step.selector==='self')return {id:citizen.id,position:citizen.position,entity:citizen};
  if(step.selector==='nearest_known_resource'){
    const ds=(world.resourceDeposits||[]).filter(d=>d.quantity>0&&known(citizen,d.id)&&(!step.resourceType||d.type===step.resourceType));
    const d=nearest(ds,citizen);return d?{id:d.id,position:d.position,entity:d}:null;
  }
  if(step.selector==='nearest_known_structure'||step.selector==='nearest_damaged_structure'){
    let xs=[...(world.buildings||[]),...temporaryShelters(world)]
      .filter(x=>x.position&&known(citizen,x.id)&&Number(x.condition??1)>0);
    if(step.selector==='nearest_damaged_structure')xs=xs.filter(x=>Number(x.condition??1)<.82);
    const x=nearest(xs,citizen);return x?{id:x.id,position:x.position,entity:x}:null;
  }
  if(step.selector==='known_project'){
    const project=nearest((world.projects||[]).filter(p=>p.status==='construction'&&p.site&&
      (p.initiatorId===citizen.id||known(citizen,p.id))),citizen,p=>p.site);
    return project?{id:project.id,position:project.site,entity:project}:null;
  }
  if(step.selector==='nearest_known_citizen'){
    const xs=(world.citizens||[]).filter(c=>c.alive&&c.id!==citizen.id&&known(citizen,c.id));
    const x=nearest(xs,citizen);return x?{id:x.id,position:x.position,entity:x}:null;
  }
  if(step.selector==='grievance_actor'){
    const g=strongestGrievance(world,citizen,at),x=g&&(world.citizens||[]).find(c=>c.id===g.againstId&&c.alive&&known(citizen,c.id));
    return x?{id:x.id,position:x.position,entity:x}:null;
  }
  if(step.selector==='loose_known_object'){
    const xs=holderCandidates(world,null).filter(o=>o.quantity>0&&(o.holderId===null||o.holderId===undefined)&&o.position&&known(citizen,o.id));
    const x=nearest(xs,citizen);return x?{id:x.id,position:x.position,entity:x}:null;
  }
  if(step.selector==='held_object'){
    const x=holderCandidates(world,citizen.id).find(o=>o.quantity>0&&o.holderId===citizen.id);
    return x?{id:x.id,position:citizen.position,entity:x}:null;
  }
  return null;
}
function triggerMatches(world,citizen,program,at){
  const kind=program.trigger?.kind||'always',t=clamp(program.trigger?.threshold??.5,0,1);
  if(kind==='always')return true;
  if(kind==='open_project')return (world.projects||[]).some(p=>p.status==='construction'&&
    (p.initiatorId===citizen.id||known(citizen,p.id)));
  if(kind==='known_structure')return (world.buildings||[]).some(b=>b.condition>0&&known(citizen,b.id));
  if(kind==='held_material')return holderCandidates(world,citizen.id).some(o=>o.holderId===citizen.id&&o.quantity>0&&!o.reservedProjectId);
  if(kind==='high_sleep')return Number(citizen.body.sleepPressure||0)>=55+t*40;
  if(kind==='low_hydration')return Number(citizen.body.hydration||100)<=55-t*35;
  if(kind==='low_calories')return Number(citizen.body.calories||100)<=55-t*35;
  if(kind==='rain')return Number(world.environment?.precipitation||0)>=t;
  if(kind==='grievance')return Boolean(strongestGrievance(world,citizen,at)?.severity>=Math.max(.08,t*.6));
  if(kind==='resource_known')return (world.resourceDeposits||[]).some(d=>d.quantity>0&&known(citizen,d.id));
  if(kind==='damaged_structure'){
    const damaged=x=>x.position&&Number(x.condition??1)>0&&Number(x.condition??1)<.75&&known(citizen,x.id);
    return (world.buildings||[]).some(damaged)||(world.objects||[]).some(damaged);
  }
  if(kind==='loose_object')return holderCandidates(world,null).some(o=>o.quantity>0&&(o.holderId===null||o.holderId===undefined)&&known(citizen,o.id));
  if(kind==='near_citizen')return (world.citizens||[]).some(c=>c.alive&&c.id!==citizen.id&&known(citizen,c.id)&&dist(citizen.position,c.position)<=10);
  return false;
}
function actionFor(world,citizen,step,target){
  const base={type:step.type,durationMinutes:step.type==='REST'?20:step.type==='DESTROY'||step.type==='DISMANTLE'?45:12,purpose:'self_directed',concepts:[]};
  if(step.type==='OBSERVE'||step.type==='REST')return base;
  if(step.type==='DROP'){
    const held=holderCandidates(world,citizen.id).find(o=>o.holderId===citizen.id&&o.quantity>0);
    return held?{...base,payload:{objectId:held.id}}:null;
  }
  if(!target)return null;
  if(step.type==='BUILD'){
    const concepts=(world.designs.find(d=>d.id===target.entity.designId)?.concepts||[]).filter(concept=>knows(citizen,concept));
    return concepts.length?{...base,targetId:target.id,concepts,purpose:'construct',durationMinutes:30,
      payload:{projectId:target.id,workMinutes:30}}:null;
  }
  if(step.type==='DRINK'||step.type==='EAT')return {...base,targetId:target.id};
  if(step.type==='GATHER')return {...base,targetId:target.id,payload:{quantity:step.quantity??1}};
  if(step.type==='PICKUP')return {...base,targetId:target.id};
  if(step.type==='COMMUNICATE')return {...base,targetId:target.id,payload:{primitiveSignal:step.signal||'attention'}};
  if(step.type==='CARE')return {...base,targetId:target.id};
  if(step.type==='TRANSFER'){
    const held=holderCandidates(world,citizen.id).find(o=>o.holderId===citizen.id&&o.quantity>0);
    return held?{...base,targetId:target.id,payload:{objectId:held.id}}:null;
  }
  if(step.type==='EXPERIMENT'&&step.operations){const ids=[target.id,...holderCandidates(world,citizen.id).filter(o=>o.holderId===citizen.id&&o.id!==target.id&&o.quantity>0&&!o.reservedProjectId).slice(0,7).map(o=>o.id)];const maxSlot=Math.max(...step.operations.flatMap(op=>[op.target,op.source,op.tool].filter(Number.isInteger)));if(maxSlot>=ids.length)return null;return {...base,payload:{operations:structuredClone(step.operations),inputObjectIds:ids.slice(0,maxSlot+1)}};}
  if(step.type==='EXPERIMENT')return {...base,targetId:target.id,payload:{targetIds:[target.id],methodCode:'observe'}};
  if(step.type==='REPAIR'){
    const material=holderCandidates(world,citizen.id).find(o=>o.holderId===citizen.id&&o.quantity>0&&o.id!==target.id);
    return material?{...base,targetId:target.id,payload:{materialObjectId:material.id,effortMinutes:30}}:null;
  }
  if(step.type==='DESTROY'||step.type==='DISMANTLE')return {...base,targetId:target.id,payload:{effortMinutes:45}};
  return null;
}
export function bindProgramInstruction(world,citizen,step,at,run={},planConstruction){
  if(step.selector==='new_project'){
    const actions=planConstruction?.(world,citizen,at)?.proposal.actions||[];
    return step.form?actions.map(action=>action.type==='BUILD'?{...action,payload:{...action.payload,form:step.form}}:action):actions;
  }
  let target;
  if(['last_salvage','last_pickup','last_output'].includes(step.selector)){
    const ids=step.selector==='last_salvage'?run.salvageIds||[]:step.selector==='last_output'?run.outputIds||[]:[run.pickedUpId];
    const objects=ids.map(id=>world.objects.find(object=>object.id===id&&object.quantity>0&&object.position&&known(citizen,id)&&
      (step.selector==='last_salvage'?object.holderId==null&&!object.reservedProjectId:object.holderId===citizen.id)));
    const object=nearest(objects,citizen);
    if(object)target={id:object.id,position:step.selector==='last_salvage'?object.position:citizen.position,entity:object};
  }else target=resolveSelector(world,citizen,step,at);
  const terminal=actionFor(world,citizen,step,target);
  if(!terminal)return [];
  if(target?.position&&!['MOVE','OBSERVE','REST','DROP'].includes(terminal.type)&&dist(citizen.position,target.position)>1.8){
    return [{type:'MOVE',durationMinutes:Math.max(2,Math.ceil(dist(citizen.position,target.position)*2)),targetId:target.id,
      targetPosition:target.position,purpose:'self_directed',concepts:[]},terminal];
  }
  return [terminal];
}

export function* availablePrograms(world,citizen,at=world.clock.worldMinute,offset=0,planConstruction){
  const programs=ensurePrograms(citizen);
  for(let i=0;i<programs.length;i++){
    const program=programs[(i+offset)%programs.length];
    if(program.enabled===false)continue;
    if(program.lastRunWorldMinute!==null&&Number(at)-Number(program.lastRunWorldMinute)<program.cooldownMinutes)continue;
    if(!triggerMatches(world,citizen,program,at))continue;
    const actions=[];
    let nextStep=0;
    for(const step of program.steps){
      nextStep++;
      const bound=bindProgramInstruction(world,citizen,step,at,{},planConstruction);
      if(program.binding==='live'&&!bound.length&&!step.optional)break;
      actions.push(...bound);
      if((program.binding==='live'&&bound.length)||actions.length>=6)break;
    }
    if(!actions.length)continue;
    const reuseValue=program.source==='citizen-authored'?.14-.08*Number(program.failedRuns||0):0;
    yield {source:'self-program',affordanceFamily:'program-run',programId:program.id,concepts:[],actions,reuseValue,
      ...(program.binding==='live'?{programRun:{steps:program.steps,nextStep}}:{})};
  }
}
export function availableProgram(world,citizen,at=world.clock.worldMinute){
  return availablePrograms(world,citizen,at).next().value??null;
}
export function recordProgramRun(world,citizen,proposal,at){
  const program=programForCitizen(world,citizen,proposal.programId);
  if(!program)return;
  program.lastRunWorldMinute=Number(at)||0;
  program.runCount=Math.min(100000,Number(program.runCount||0)+1);
  const instructions=proposal.programRun?.steps||program.steps;
  appendEvent(world,'PROGRAM_TRIGGERED',citizen.id,{programId:program.id,runCount:program.runCount,
    ...(program.language?{language:program.language}:{}),
    actionTypes:program.binding==='live'?instructions.map(step=>step.type):proposal.actions.map(action=>action.type)},[],at);
}

export function programProposal(world,citizen,at=world.clock.worldMinute){
  const proposal=availableProgram(world,citizen,at);
  if(proposal)recordProgramRun(world,citizen,proposal,at);
  return proposal;
}
export function maybeLearnRoutineFromExperience(world,citizen,family,at=world.clock.worldMinute){
  const outcomes=citizen?.cognition?.local?.outcomes||{},o=outcomes[family];
  if(!o||Number(o.successes||0)<5)return null;
  const programs=ensurePrograms(citizen);
  if(programs.some(p=>p.sourceFamily===family&&p.enabled!==false))return null;
  const templates={
    gather:{name:'resource routine',trigger:{kind:'resource_known',threshold:.5},cooldownMinutes:180,steps:[{type:'GATHER',selector:'nearest_known_resource'}]},
    rest:{name:'rest routine',trigger:{kind:'high_sleep',threshold:.55},cooldownMinutes:180,steps:[{type:'REST',selector:'self'}]},
    communicate:{name:'contact routine',trigger:{kind:'near_citizen',threshold:.5},cooldownMinutes:120,steps:[{type:'COMMUNICATE',selector:'nearest_known_citizen'}]},
    care:{name:'care routine',trigger:{kind:'near_citizen',threshold:.5},cooldownMinutes:180,steps:[{type:'CARE',selector:'nearest_known_citizen'}]},
    pickup:{name:'salvage routine',trigger:{kind:'loose_object',threshold:.5},cooldownMinutes:120,steps:[{type:'PICKUP',selector:'loose_known_object'}]},
    repair:{name:'repair routine',trigger:{kind:'damaged_structure',threshold:.5},cooldownMinutes:240,steps:[{type:'REPAIR',selector:'nearest_damaged_structure'}]},
  };
  const spec=templates[family];
  return spec?createCitizenProgram(world,citizen,{...spec,sourceFamily:family},at,'learned-routine'):null;
}
const PROGRAM_PATTERNS={
  GATHER:['nearest_known_resource','resource_known'],
  PICKUP:['loose_known_object','loose_object'],
  REPAIR:['nearest_damaged_structure','damaged_structure'],
  DISMANTLE:['nearest_known_structure','known_structure'],
  DESTROY:['nearest_known_structure','known_structure'],
  BUILD:['known_project','open_project'],
  EXPERIMENT:['held_object','held_material'],
  COMMUNICATE:['nearest_known_citizen','near_citizen'],
  CARE:['nearest_known_citizen','near_citizen'],
  REST:['self','high_sleep'],
};

function programFromPlan(world,citizen,plan){
  if(!plan||plan.status!=='completed'||!plan.affordanceFamily||plan.affordanceFamily==='program-run')return null;
  const steps=[];
  let trigger;
  for(const action of plan.actions||[]){
    const pattern=PROGRAM_PATTERNS[action.type];
    if(!pattern)continue;
    // Reuse a tested physical operation sequence, not an arbitrary payload.
    if(action.type==='EXPERIMENT'&&!action.payload?.operations)continue;
    if(['DESTROY','DISMANTLE'].includes(action.type)&&!world.buildings.some(b=>b.id===action.targetId))continue;
    const [selector,kind]=action.type==='BUILD'&&action.payload?.site?['new_project','held_material']:pattern;
    trigger??={kind,threshold:.5};
    const deposit=action.type==='GATHER'?world.resourceDeposits.find(d=>d.id===action.targetId):null;
    steps.push({type:action.type,selector,resourceType:deposit?.type,operations:action.payload?.operations,
      signal:action.payload?.primitiveSignal});
    if(steps.length===3)break;
  }
  if(!steps.length)return null;
  if(steps.length===1&&['DISMANTLE','DESTROY'].includes(steps[0].type)){
    steps[0].attempts=3;
    steps.push({type:'PICKUP',selector:'last_salvage'},
      {type:'EXPERIMENT',selector:'last_pickup'},
      {type:'BUILD',selector:'new_project',optional:true});
  }
  if(steps.every(step=>step.type!=='REST')&&(citizen.plans||[]).slice(-12).some(other=>other.status==='completed'&&
    other.actions?.at(-1)?.type==='REST'))steps.push({type:'REST',selector:'self'});
  const family=`authored:${plan.affordanceFamily}`;
  const previous=ensurePrograms(citizen).find(program=>program.enabled!==false&&program.sourceFamily===family);
  if(previous&&(Number(previous.failedRuns||0)<2||previous.sourcePlanId===plan.id||
    JSON.stringify(previous.steps)===JSON.stringify(steps.map(cleanStep))))return null;
  const failures=citizen.cognition?.local?.outcomes?.[plan.affordanceFamily]?.failures||0;
  return {name:`${steps[0].type.toLowerCase()} procedure`,binding:'live',sourceFamily:family,sourcePlanId:plan.id,steps,trigger,
    cooldownMinutes:Math.min(360,90+Number(failures)*15)};
}

export function programAuthorshipSource(world,citizen){
  const plans=citizen.plans||[];
  for(let i=plans.length-1;i>=Math.max(0,plans.length-12);i--){
    if(programFromPlan(world,citizen,plans[i]))return plans[i];
  }
  return null;
}

export function authorProgram(world,citizen,planId,at){
  const source=(citizen.plans||[]).find(plan=>plan.id===planId);
  const spec=programFromPlan(world,citizen,source);
  if(!spec)throw new Error('program_source_unavailable');
  const previous=citizen.programs.find(program=>program.enabled!==false&&program.sourceFamily===spec.sourceFamily);
  if(previous)previous.enabled=false;
  try{return createCitizenProgram(world,citizen,spec,at,'citizen-authored');}
  catch(error){if(previous)previous.enabled=true;throw error;}
}

export function recordProgramOutcome(world,citizen,plan,ok){
  if(!plan?.programId)return;
  const program=plan.workshopDevice
    ?world.objects.find(object=>object.id===plan.programId)?.workshop
    :citizen.programs?.find(item=>item.id===plan.programId);
  if(program)program.failedRuns=ok?0:Math.min(3,Number(program.failedRuns||0)+1);
}

export function programSummary(citizen){
  return (citizen.programs||[]).slice(-16).map(p=>({id:p.id,name:p.name,trigger:p.trigger,stepTypes:p.steps.map(s=>s.type),enabled:p.enabled!==false,runCount:Number(p.runCount||0),source:p.source,createdWorldMinute:p.createdWorldMinute,lastRunWorldMinute:p.lastRunWorldMinute}));
}

const WORKSHOP_CRAFT_INTERVAL=720;
const WORKSHOP_REVISION_INTERVAL=120;
const WORKSHOP_STRUCTURES=new Set(['structure','shelter','platform','enclosure','tower','channel']);
const WORKSHOP_MATERIALS=new Set(['timber','wood','stone','clay','ore','composite']);
const workshopCache=new Map();
const WORKSHOP_SELECTORS={
  OBSERVE:['self'],REST:['self'],GATHER:['nearest_known_resource'],EAT:['nearest_known_resource'],DRINK:['nearest_known_resource'],
  CARE:['nearest_known_citizen'],COMMUNICATE:['nearest_known_citizen','grievance_actor'],TRANSFER:['nearest_known_citizen'],
  EXPERIMENT:['held_object','last_pickup','last_output'],PICKUP:['loose_known_object','last_salvage'],DROP:['self'],
  REPAIR:['nearest_damaged_structure'],DISMANTLE:['nearest_known_structure','nearest_damaged_structure'],
  DESTROY:['nearest_known_structure','nearest_damaged_structure'],BUILD:['known_project','new_project']
};


function compileWorkshop(source){
  const cached=workshopCache.get(source);
  if(cached)return cached;
  const compiled=compileWorkshopJavaScript(source);
  const paths=workshopPaths(compiled);
  if(paths.every(path=>!path.length))throw new Error('workshop_actions_required');
  for(const path of paths){
    for(const step of path){
      const selectors=Object.hasOwn(WORKSHOP_SELECTORS,step.type)?WORKSHOP_SELECTORS[step.type]:null;
      if(!selectors?.includes(step.selector))throw new Error('workshop_action_invalid');
      if(step.optional!==undefined&&typeof step.optional!=='boolean')throw new Error('workshop_optional_invalid');
      if(step.quantity!==undefined&&step.type!=='GATHER')throw new Error('workshop_quantity_invalid');
      if(step.form!==undefined&&(step.type!=='BUILD'||step.selector!=='new_project'||!WORKSHOP_STRUCTURES.has(step.form)))
        throw new Error('workshop_form_invalid');
      if(step.operations!==undefined&&(!Array.isArray(step.operations)||step.type!=='EXPERIMENT'))
        throw new Error('workshop_operations_invalid');
      if(step.attempts!==undefined&&(!Number.isInteger(step.attempts)||step.attempts<1||step.attempts>4||
        !['DISMANTLE','DESTROY'].includes(step.type)))throw new Error('workshop_attempts_invalid');
      if(step.resourceType!==undefined&&(step.selector!=='nearest_known_resource'||!['water','food','timber','stone','clay','ore'].includes(step.resourceType)))
        throw new Error('workshop_resource_invalid');
      if(step.signal!==undefined&&(step.type!=='COMMUNICATE'||!['attention','danger','need','point','accept','reject'].includes(step.signal)))
        throw new Error('workshop_signal_invalid');
    }
    if(!path.length)continue;
    const valid=validateProgramSpec({binding:'live',trigger:{kind:'always'},steps:path});
    if(!valid.ok)throw new Error(valid.reason);
  }
  if(workshopCache.size>=24)workshopCache.delete(workshopCache.keys().next().value);
  workshopCache.set(source,compiled);
  return compiled;
}

function heldWorkshopMaterial(object,citizen){
  return object.holderId===citizen.id&&!object.reservedProjectId&&!object.workshop&&WORKSHOP_MATERIALS.has(object.material);
}
function workshopMaterial(object,citizen){
  return heldWorkshopMaterial(object,citizen)&&Number.isFinite(object.massPerUnitKg)&&object.massPerUnitKg>0&&objectMass(object)>=.5;
}
function workshopReady(citizen,at,device=null){
  if(device)return citizen.alive&&at-(device.workshop.lastEditedWorldMinute??device.workshop.createdWorldMinute)>=WORKSHOP_REVISION_INTERVAL;
  return citizen.alive&&at-(citizen.workshopHistory?.lastCraftWorldMinute??-Infinity)>=WORKSHOP_CRAFT_INTERVAL;
}

function workshopLiteral(value){
  if(Array.isArray(value))return '['+value.map(workshopLiteral).join(', ')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).map(([key,item])=>`${key}: ${workshopLiteral(item)}`).join(', ')+'}';
  return JSON.stringify(value);
}

function workshopLine({type,selector,...options}){
  const args=[JSON.stringify(type),JSON.stringify(selector)];
  if(Object.keys(options).length)args.push(workshopLiteral(options));
  return `world.act(${args.join(', ')});`;
}

function workshopSteps(world,plan){
  const steps=[];
  for(const action of plan.actions||[]){
    const pattern=PROGRAM_PATTERNS[action.type];
    const consumption=action.type==='DRINK'||action.type==='EAT';
    if(!pattern&&!consumption)continue;
    const deposit=consumption||action.type==='GATHER'
      ?world.resourceDeposits.find(item=>item.id===action.targetId):null;
    if(consumption&&!deposit)continue;
    const step={type:action.type,selector:consumption?'nearest_known_resource':pattern[0]};
    if(action.type==='BUILD'&&action.payload?.site){
      step.selector='new_project';
      if(WORKSHOP_STRUCTURES.has(action.payload.form))step.form=action.payload.form;
    }
    if(action.type==='EXPERIMENT'&&action.payload?.operations){
      step.operations=action.payload.operations;
      steps.push(step,{type:'EXPERIMENT',selector:'last_output',optional:true});
      break;
    }
    if(deposit&&step.selector==='nearest_known_resource')step.resourceType=deposit.type;
    if(action.type==='COMMUNICATE')step.signal=action.payload?.primitiveSignal||'attention';
    if(['DISMANTLE','DESTROY'].includes(action.type)){
      step.attempts=3;
      return [step,{type:'PICKUP',selector:'last_salvage',optional:true},
        {type:'EXPERIMENT',selector:'last_pickup',optional:true},{type:'BUILD',selector:'new_project',optional:true}];
    }
    steps.push(step);
    if(steps.length===3)break;
  }
  return steps;
}

export function workshopOpportunity(world,citizen,at,inventory=world.objects){
  if(!citizen.alive||!citizen.possessions?.length)return null;
  const strategy=citizen.activeGoal;
  if(strategy?.workshopDraft&&strategy.expiresWorldMinute>at&&validateWorkshop(world,citizen,strategy.workshopDraft,at).ok)
    return strategy.workshopDraft;
  const device=inventory.find(object=>usableWorkshopDevice(object,citizen)&&workshopReady(citizen,at,object)&&
    (object.workshop.failedRuns>0||at-(object.workshop.lastEditedWorldMinute??object.workshop.createdWorldMinute)>=WORKSHOP_CRAFT_INTERVAL));
  const material=!device&&workshopReady(citizen,at)?inventory.find(object=>workshopMaterial(object,citizen)):null;
  if(!device&&!material)return null;
  const plans=(citizen.plans||[]).slice(-12);
  for(let i=plans.length-1;i>=0;i--){
    const plan=plans[i];
    if(plan.status!=='completed'||!plan.affordanceFamily||plan.affordanceFamily==='workshop'||
      device?.workshop.sourcePlanId===plan.id||citizen.workshopHistory?.recentPlanIds?.includes(plan.id))continue;
    const steps=workshopSteps(world,plan);
    if(!steps.length||steps.every(step=>step.type==='REST'))continue;
    const priorNeeds=plans.findLast(item=>item.status==='completed'&&['DRINK','EAT'].includes(item.actions?.at(-1)?.type));
    const response=(priorNeeds&&workshopSteps(world,priorNeeds).at(-1))||{type:'REST',selector:'self'};
    const sensor=response.type==='DRINK'?'hydration':response.type==='EAT'?'calories':'sleepPressure';
    const guard=sensor==='sleepPressure'?'>=':'<';
    const threshold=Math.round((sensor==='sleepPressure'?62:44)+12*clamp(citizen.psychology?.riskTolerance,0,1));
    const commands=steps.length===1&&steps[0].type==='GATHER'
      ?`if (world.read("heldMaterialKg") < 4) {\n    for (let i = 0; i < 2; i++) {\n      world.act("GATHER", "nearest_known_resource", {${steps[0].resourceType?`resourceType: "${steps[0].resourceType}", `:''}quantity: 1 + i});\n    }\n  }`
      :steps.map(workshopLine).join('\n  ');
    const code=`const need = world.read("${sensor}");\nif (need ${guard} ${threshold}) {\n  ${workshopLine(response)}\n} else {\n  ${commands}\n}`;
    if(code===device?.workshop.code||code.length>WORKSHOP_SOURCE_LIMIT)continue;
    return {
      name:device?.workshop.name??`${steps[0].type.toLowerCase()} device`,
      ...(device?{deviceId:device.id}:{materialId:material.id}),sourcePlanId:plan.id,code
    };
  }
  return null;
}

export function workshopResources(citizen,at,inventory){
  const material=workshopReady(citizen,at)?inventory.find(object=>workshopMaterial(object,citizen)):null;
  const device=inventory.find(object=>usableWorkshopDevice(object,citizen)&&workshopReady(citizen,at,object));
  if(!material&&!device)return null;
  return {
    ...(material?{materialId:material.id}:{}),
    ...(device?{device:{id:device.id,name:device.workshop.name,code:device.workshop.code,
      revision:device.workshop.revision??1,failedRuns:device.workshop.failedRuns??0}}:{})
  };
}

function workshopInputs(world,citizen,spec,at){
  if(typeof spec?.name!=='string'||!spec.name.trim()||spec.name.length>48)throw new Error('workshop_name_invalid');
  if(spec.sourcePlanId&&!citizen.plans?.some(item=>item.id===spec.sourcePlanId&&item.status==='completed'))
    throw new Error('workshop_evidence_unavailable');
  const device=spec.deviceId?world.objects.find(object=>object.id===spec.deviceId):null;
  if(spec.deviceId&&(!device||!usableWorkshopDevice(device,citizen)))throw new Error('workshop_device_unavailable');
  if(!workshopReady(citizen,at,device))throw new Error('workshop_unavailable');
  if(device&&device.workshop.code===spec.code)throw new Error('workshop_code_unchanged');
  const material=device?null:world.objects.find(object=>object.id===spec.materialId);
  if(!device&&(!material||!workshopMaterial(material,citizen)))throw new Error('workshop_material_unavailable');
  compileWorkshop(spec.code);
  return {material,device};
}

export function validateWorkshop(world,citizen,spec,at){
  try{workshopInputs(world,citizen,spec,at);return {ok:true};}
  catch(error){return {ok:false,reason:error.message};}
}

export function craftWorkshopDevice(world,citizen,spec,at){
  const {material,device}=workshopInputs(world,citizen,spec,at);
  const object=device??transformMaterials(world,citizen,{
    consume:[{objectId:material.id,quantity:.5/material.massPerUnitKg}],
    output:{kind:'programmable_device',material:material.material,quantity:1,massPerUnitKg:.5},
    process:'workshop'
  },at);
  const previous=object.workshop,revision=(previous?.revision??(previous?1:0))+1;
  object.workshop={
    id:object.id,name:spec.name.trim(),language:'javascript',code:spec.code,binding:'live',revision,
    createdBy:previous?.createdBy??citizen.id,sourcePlanId:spec.sourcePlanId??null,
    createdWorldMinute:previous?.createdWorldMinute??at,lastEditedBy:citizen.id,lastEditedWorldMinute:at,
    lastRunWorldMinute:null,runCount:previous?.runCount??0
  };
  if(!device){
    const previousIds=citizen.workshopHistory?.recentPlanIds||[];
    const recentPlanIds=spec.sourcePlanId?[...previousIds,spec.sourcePlanId].slice(-8):previousIds;
    citizen.workshopHistory={lastCraftWorldMinute:at,recentPlanIds};
  }
  if(citizen.activeGoal?.workshopDraft?.code===spec.code)delete citizen.activeGoal.workshopDraft;
  appendEvent(world,device?'DEVICE_REPROGRAMMED':'DEVICE_INVENTED',citizen.id,{
    deviceId:object.id,name:object.workshop.name,language:'javascript',revision,
    sourcePlanId:spec.sourcePlanId??null,...(material?{materialId:material.id}:{})
  },[object.provenance.eventId],at);
  return object;
}

function usableWorkshopDevice(object,citizen){
  return object.holderId===citizen.id&&object.quantity>=1&&(object.condition??1)>0&&!object.reservedProjectId&&object.workshop;
}

export function programForCitizen(world,citizen,id){
  return citizen.programs?.find(item=>item.id===id)??
    world.objects.find(object=>object.id===id&&usableWorkshopDevice(object,citizen))?.workshop;
}

export function workshopProgram(world,citizen,at,planConstruction,inventory=world.objects){
  for(const device of inventory){
    if(!usableWorkshopDevice(device,citizen))continue;
    const program=device.workshop;
    const cooldown=120+60*(program.failedRuns||0);
    if(program.lastRunWorldMinute!==null&&at-program.lastRunWorldMinute<cooldown)continue;
    let heldMass;
    const read=sensor=>{
      if(sensor==='rain')return Number(world.environment?.precipitation??0);
      if(sensor==='temperature')return Number(world.environment?.temperatureC??18);
      if(sensor==='deviceCondition')return Number(device.condition??1);
      if(sensor==='heldMaterialKg')return heldMass??=inventory.reduce((mass,object)=>mass+(heldWorkshopMaterial(object,citizen)?objectMass(object):0),0);
      return Number(citizen.body[sensor]);
    };
    if(program.lastEvaluationFailedWorldMinute!=null&&at-program.lastEvaluationFailedWorldMinute<cooldown)continue;
    let steps;
    try{steps=workshopInstructions(compileWorkshop(program.code),read);}
    catch(error){
      program.lastEvaluationFailedWorldMinute=at;
      program.failedRuns=Math.min(3,(program.failedRuns||0)+1);
      appendEvent(world,'DEVICE_PROGRAM_FAILED',citizen.id,{deviceId:device.id,reason:error.message,revision:program.revision??1},[],at);
      continue;
    }
    for(let i=0;i<steps.length;i++){
      const actions=bindProgramInstruction(world,citizen,steps[i],at,{},planConstruction);
      if(actions.length)return {source:'self-program',affordanceFamily:'program-run',programId:device.id,concepts:[],actions,
        reuseValue:.19-.08*(program.failedRuns||0),programRun:{steps:structuredClone(steps),nextStep:i+1}};
      if(!steps[i].optional)break;
    }
  }
  return null;
}
