import {lifeContext,recentFailure} from './civilization.js';
import {holderCandidates,temporaryShelters} from './decision-objects.js';
import {recentKnowledge} from './knowledge-storage.js';
import {validateProposalKnowledge,knows,knowsEntity} from './epistemics.js';
import {ACTION_TYPES,SAFE_REFLEX_ACTIONS} from './constants.js';
import {startAction,activeAction,interruptAction} from './actions.js';
import {stableId} from './rng.js';
import {observeObject,resourceConceptId,structureConceptId,sensoryEvidence} from './perception.js';
import {objectMass,availableRation} from './materials.js';
import {adoptBelief} from './beliefs.js';
import {chooseAffordance,constructionOpportunity,explorationTarget} from './affordances.js';
import {bindProgramInstruction,recordProgramRun,programSummary,programForCitizen,validateWorkshop,workshopOpportunity,workshopResources} from './programming.js';
import {nearestDryLandPoint,isSleepUnsafeTerrainKind,terrainAt} from './terrain.js';
import {validatePhysicalAction,cleanPhysicalPayload} from './physical-actions.js';
import {procedureSummary} from './procedures.js';

const WORKSHOP_DRAFT_INSTRUCTIONS=`To invent or rewrite a device, add workshopDraft with a name and a JavaScript code string. Choose either the supplied materialId for a new invention or deviceId to rewrite a held device. The example is optional inspiration. You may write your own conditions, arithmetic, let/const variables, and loops such as for (let i = 0; i < 3; i++) { ... }. Call world.read for rain, temperature, hydration, calories, health, sleepPressure, deviceCondition or heldMaterialKg. Use world.act("GATHER", "nearest_known_resource", {resourceType: "timber", quantity: 1 + i}); to harvest, and world.act("BUILD", "new_project", {form: "platform", optional: true}); to start a project. You can experiment with physical operations, for example world.act("EXPERIMENT", "held_object", {operations: [{primitive: "shape", target: 0, form: "hollow", workJ: 200}]}); then world.act("EXPERIMENT", "last_output"); to study the result. Write at most twelve actions on any execution path. Preserve the Citizen's access to known targets and held materials.`;

function heldObjects(world,citizen){return holderCandidates(world,citizen.id).filter(o=>o.holderId===citizen.id&&o.quantity>0);}
export function buildCognitiveContext(world,citizen,at=world.clock.worldMinute){
  const nearbyCitizens=world.citizens.filter(other=>other.id!==citizen.id&&other.alive&&Math.hypot(other.position.x-citizen.position.x,other.position.y-citizen.position.y)<=10&&knowsEntity(citizen,other.id)).slice(0,12).map(other=>({id:other.id,selfName:other.selfName}));
  const knownResources=world.resourceDeposits.filter(deposit=>knowsEntity(citizen,deposit.id)&&knows(citizen,resourceConceptId(deposit))).slice(0,12).map(deposit=>({entityId:deposit.id,conceptId:resourceConceptId(deposit),position:deposit.position,evidence:sensoryEvidence(deposit)}));
  const held=heldObjects(world,citizen);
  const possessions=held.slice(0,12).map(object=>({id:object.id,kind:object.kind,massKg:objectMass(object),quantity:object.quantity,provenanceType:object.provenance?.type||null}));
  const projects=world.projects.filter(project=>project.status==='construction'&&(project.initiatorId===citizen.id||knowsEntity(citizen,project.id))).slice(0,8).map(project=>({id:project.id,position:project.site,progress:project.workRequiredMinutes?Math.round(project.workDoneMinutes/project.workRequiredMinutes*100):0}));
  const knownStructures=[...(world.buildings||[]),...temporaryShelters(world)].filter(entity=>knowsEntity(citizen,entity.id)&&knows(citizen,structureConceptId(entity))).slice(0,12).map(entity=>({entityId:entity.id,conceptId:structureConceptId(entity),position:entity.position,physicalEvidence:{boundedCover:true,thermalProtection:Number(entity.properties?.thermalProtection??entity.protection?.thermal??.5)}}));
  const activeGoal=citizen.activeGoal?.kind==='strategy-v1'?{kind:'strategy-v1',focus:citizen.activeGoal.focus||null,intent:citizen.activeGoal.intent,actionBias:(citizen.activeGoal.actionBias||[]).slice(0,8),partnerIds:(citizen.activeGoal.partnerIds||[]).slice(0,6),successSignals:(citizen.activeGoal.successSignals||[]).slice(0,8),expiresWorldMinute:citizen.activeGoal.expiresWorldMinute}:citizen.activeGoal?{concepts:(citizen.activeGoal.concepts||[]).slice(0,12),actionTypes:(citizen.activeGoal.actionTypes||[]).slice(0,8)}:null;
  const workshop=workshopResources(citizen,at,held);
  if(workshop){
    workshop.example=workshopOpportunity(world,citizen,at,held);
    workshop.instructions=WORKSHOP_DRAFT_INSTRUCTIONS;
  }
  return {life:lifeContext(world,citizen),...(workshop?{workshop}:{}),worldMinute:at,self:{id:citizen.id,body:{hydration:citizen.body.hydration,calories:citizen.body.calories,sleepPressure:citizen.body.sleepPressure,health:citizen.body.health},position:citizen.position,psychology:citizen.psychology,activeGoal,programs:programSummary(citizen).slice(-8),procedures:procedureSummary(world,citizen).filter(p=>p.active).slice(-8)},knowledge:recentKnowledge(citizen,32).map(entry=>({id:entry.concept,confidence:entry.confidence,evidence:(entry.provenance||[]).map(source=>source.evidence).filter(Boolean).slice(-3)})),memories:citizen.memories.slice(-12).map(memory=>({kind:memory.kind,content:memory.content,confidence:memory.confidence})),knownEntities:nearbyCitizens,knownResources,knownStructures,possessions,projects,relationships:Object.fromEntries(Object.entries(citizen.relationships).filter(([id])=>knowsEntity(citizen,id)).slice(0,12)),beliefs:(citizen.beliefs||[]).slice(-12).map(belief=>({id:belief.id,stanceCode:belief.stanceCode,conceptIds:belief.conceptIds,confidence:belief.confidence})),externalDirection:world.privateHumanIntents[citizen.id]?.intent||null};
}

function validateBeliefUpdates(citizen,proposal){for(const b of proposal?.beliefUpdates||[]){for(const concept of b.conceptIds||[])if(!knows(citizen,concept))return {ok:false,reason:`unknown_concept:${concept}`};}return {ok:true};}
function validatePayload(world,citizen,a){let held;const holds=id=>(held??=new Set(heldObjects(world,citizen).map(o=>o.id))).has(id);const p=a.payload||{};if(a.type==='WORKSHOP')return validateWorkshop(world,citizen,p,world.clock.worldMinute);const physical=validatePhysicalAction(world,citizen,a);if(!physical.ok)return physical;if(a.type==='DROP'&&p.objectId&&!holds(p.objectId))return {ok:false,reason:`object_not_held:${p.objectId}`};if(a.type==='REPAIR'&&p.materialObjectId&&!holds(p.materialObjectId))return {ok:false,reason:`repair_material_not_held:${p.materialObjectId}`};if(['BUILD','ASSEMBLE','CUT','DIG','HEAT','COOL','MIX'].includes(a.type)){for(const id of p.inputObjectIds||p.transformation?.inputObjectIds||[])if(!holds(id))return {ok:false,reason:`object_not_held:${id}`};}if(a.type==='TRANSFER'&&p.objectId&&!holds(p.objectId))return {ok:false,reason:`object_not_held:${p.objectId}`};if(['TEACH','COMMUNICATE','PROMISE','CLAIM'].includes(a.type)){for(const c of [p.concept,...(p.conceptIds||[]),p.purposeConcept,p.ruleConcept].filter(Boolean))if(!knows(citizen,c))return {ok:false,reason:`unknown_concept:${c}`};}if(a.type==='COMMUNICATE'&&p.beliefId&&!(citizen.beliefs||[]).some(b=>b.id===p.beliefId))return {ok:false,reason:`belief_not_held:${p.beliefId}`};return {ok:true};}
export function validateCognitiveProposal(world,citizen,proposal){if(!proposal||typeof proposal!=='object')return {ok:false,reason:'proposal_invalid'};const knowledge=validateProposalKnowledge(world,citizen,proposal);if(!knowledge.ok)return knowledge;const beliefs=validateBeliefUpdates(citizen,proposal);if(!beliefs.ok)return beliefs;if(!Array.isArray(proposal.actions))return {ok:false,reason:'actions_required'};for(const a of proposal.actions){if(!ACTION_TYPES.has(a.type))return {ok:false,reason:`action_invalid:${a.type}`};if(a.targetId&&a.targetId!==citizen.id&&!knowsEntity(citizen,a.targetId)&&!world.projects.some(p=>p.id===a.targetId&&p.initiatorId===citizen.id))return {ok:false,reason:`unknown_target:${a.targetId}`};const pv=validatePayload(world,citizen,a);if(!pv.ok)return pv;}return {ok:true};}
function preparePlannedAction(world,citizen,plan,action){
  if(action?.type!=='SLEEP')return action;
  if(!isSleepUnsafeTerrainKind(terrainAt(world,citizen.position.x,citizen.position.y).kind))return action;
  const dry=nearestDryLandPoint(world,citizen.position,10,{sleepSafe:true});
  if(dist(citizen.position,dry)<=.1){
    // No safe endpoint nearby. Rest briefly, then reconsider local conditions.
    return plan.actions[plan.cursor]={type:'REST',durationMinutes:10,purpose:'survival'};
  }
  const escape={
    type:'MOVE',
    durationMinutes:Math.max(2,Math.ceil(dist(citizen.position,dry)*2)),
    targetPosition:dry,
    purpose:'survival',
    concepts:[]
  };
  plan.actions.splice(plan.cursor,0,escape);
  return escape;
}

export function applyAcceptedPlan(world,citizen,proposal,at=world.clock.worldMinute){
  const validation=validateCognitiveProposal(world,citizen,proposal);
  if(!validation.ok)throw new Error(validation.reason);
  for(const belief of proposal.beliefUpdates||[])adoptBelief(world,citizen,belief,{kind:'reflection'},at);
  const current=activeAction(world,citizen);
  if(current&&['OBSERVE','REST'].includes(current.type))interruptAction(world,citizen,'cognitive_plan',at);
  else if(current)throw new Error('citizen_busy');
  const sequence=Math.max(Number(citizen.planSequence)||0,citizen.plans.length);
  const plan={id:stableId('plan',citizen.id,sequence,at),createdWorldMinute:at,
    concepts:[...(proposal.concepts||[])],actions:proposal.actions,status:'active',cursor:0,
    source:proposal.source||'cognition',affordanceFamily:proposal.affordanceFamily||null};
  if(plan.source==='self-program'){
    const program=programForCitizen(world,citizen,proposal.programId);
    if(program){
      plan.programId=program.id;
      if(program.binding==='live'&&proposal.programRun){
        plan.programRun={steps:structuredClone(program.steps||proposal.programRun.steps),nextStep:proposal.programRun.nextStep,attempt:1};
        if(program.language)plan.workshopDevice=true;
      }
    }
  }
  citizen.planSequence=sequence+1;
  if(!['reflex','local','self-program','personal-procedure'].includes(plan.source)){
    citizen.activeGoal={concepts:plan.concepts,actionTypes:plan.actions.map(action=>action.type),source:plan.source,createdWorldMinute:at};
  }
  citizen.plans.push(plan);
  citizen.cognition.pending=false;
  if(plan.actions.length){
    const action=preparePlannedAction(world,citizen,plan,plan.actions[0]);
    startAction(world,citizen,{...action,planId:plan.id,durationMinutes:action.durationMinutes||10},at);
    if(proposal.neuralActivation)plan.neuralActivation=proposal.neuralActivation;
    if(plan.programId&&(proposal.neuralActivation||plan.workshopDevice))recordProgramRun(world,citizen,proposal,at);
  }else plan.status='completed';
  return plan;
}
function extendProgramPlan(world,citizen,plan,completedAction,at,outcome){
  const run=plan.programRun;
  if(completedAction.type==='PICKUP')run.pickedUpId=completedAction.targetId;
  if(completedAction.type==='EXPERIMENT'&&outcome?.outputObjectIds)run.outputIds=outcome.outputObjectIds.slice(0,8);
  if(['DESTROY','DISMANTLE'].includes(completedAction.type)){
    run.salvageIds=(outcome?.salvageObjectIds||[]).slice(0,8);
    const instruction=run.steps[run.nextStep-1];
    if(outcome?.destroyed===false&&plan.cursor===plan.actions.length&&run.attempt<Number(instruction?.attempts||1)){
      run.attempt++;
      plan.actions.push(plan.actions[plan.cursor-1]);
      return;
    }
    for(const id of run.salvageIds){
      const object=world.objects.find(item=>item.id===id);
      if(object)observeObject(world,citizen,object,at);
    }
  }
  if(plan.cursor<plan.actions.length)return;
  while(run.nextStep<run.steps.length){
    const step=run.steps[run.nextStep++];
    const actions=bindProgramInstruction(world,citizen,step,at,run,constructionOpportunity);
    if(!actions.length&&step.optional)continue;
    if(!actions.length)throw new Error(`program_instruction_unavailable:${step.type}:${step.selector}`);
    const validation=validateCognitiveProposal(world,citizen,{actions,concepts:[]});
    if(!validation.ok)throw new Error(validation.reason);
    run.attempt=1;
    plan.actions.push(...actions);
    return;
  }
}

export function continuePlan(world,citizen,completedAction,at,outcome){
  if(!completedAction.planId)return false;
  const plan=citizen.plans.find(p=>p.id===completedAction.planId);
  if(!plan||plan.status!=='active')return false;
  plan.cursor++;
  if(plan.programRun)extendProgramPlan(world,citizen,plan,completedAction,at,outcome);
  if(plan.cursor>=plan.actions.length){
    plan.status='completed';
    delete plan.programRun;
    if(citizen.activeGoal)citizen.activeGoal.lastPlanCompletedWorldMinute=at;
    citizen.cognition.pending=true;
    return false;
  }
  // A flooded shore or an old zero-length escape must never recursively
  // insert MOVE before SLEEP. Hand control back to the next decision.
  if(plan.actions[plan.cursor].type==='SLEEP'&&completedAction.type==='MOVE'&&
    completedAction.purpose==='survival'&&!completedAction.targetId&&
    isSleepUnsafeTerrainKind(terrainAt(world,citizen.position.x,citizen.position.y).kind)){
    plan.status='interrupted';
    delete plan.programRun;
    citizen.cognition.pending=true;
    return false;
  }
  const action=preparePlannedAction(world,citizen,plan,plan.actions[plan.cursor]);
  startAction(world,citizen,{...action,planId:plan.id,durationMinutes:action.durationMinutes||10},at);
  return true;
}
function dist(a,b){return Math.hypot(a.x-b.x,a.y-b.y);}

function refuge(world,citizen,sleep){
  const shelters=[...(world.buildings||[]),...temporaryShelters(world)];
  let nearest=null,distance=Infinity;
  for(const s of shelters){
    if(!s.position||s.condition===0||!knowsEntity(citizen,s.id))continue;
    const d=dist(citizen.position,s.position);
    if(d<distance){distance=d;nearest=s;}
  }
  const actions=[];
  if(nearest&&distance>1.8){
    actions.push({type:'MOVE',durationMinutes:Math.max(2,Math.ceil(distance*2)),
      targetId:nearest.id,targetPosition:nearest.position,purpose:'survival',concepts:[]});
  }else if(!sleep)return null;
  else if(isSleepUnsafeTerrainKind(terrainAt(world,citizen.position.x,citizen.position.y).kind)){
    const dry=nearestDryLandPoint(world,citizen.position,10,{sleepSafe:true});
    const travel=dist(citizen.position,dry);
    if(travel>.1)actions.push({type:'MOVE',durationMinutes:Math.max(2,Math.ceil(travel*2)),
      targetPosition:dry,purpose:'survival',concepts:[]});
  }
  actions.push({type:sleep?'SLEEP':'REST',durationMinutes:sleep?240:30,purpose:'survival'});
  return {source:'reflex',concepts:[],actions};
}

export function survivalFallback(world,citizen){
  if(!citizen.alive||citizen.currentActionId)return null;
  const b=citizen.body,ambient=Number(world.environment?.temperatureC??18);
  if(b.ageMinutes<2*525600&&(b.hydration<55||b.calories<55||b.sleepPressure>75)){
    const caregiver=Object.keys(citizen.relationships||{})[0]||citizen.knownEntityIds.find(id=>id!==citizen.id);
    const actions=caregiver?[{type:'COMMUNICATE',durationMinutes:2,targetId:caregiver,
      purpose:'survival',payload:{primitiveSignal:'need'}}]:[];
    actions.push({type:'REST',durationMinutes:8,purpose:'survival'});
    return {source:'reflex',concepts:[],actions};
  }
  const past=citizen.cognition?.life?.returned?.conditions;
  const thirsty=b.hydration<(past?.hydration<15?50:35);
  const hungry=b.calories<(past?.calories<10?45:30);
  const tired=b.sleepPressure>(past?.sleepPressure>95?75:85);
  // An unavailable resource must yield to the other needs. Cold-weather
  // shelter seeking used to preempt even critical food and water decisions.
  const drink=thirsty&&nearestKnownResourcePlan(world,citizen,'water','DRINK');
  const eat=hungry&&nearestKnownResourcePlan(world,citizen,'food','EAT');
  if(b.hydration<15&&drink)return drink;
  if(b.calories<10&&eat)return eat;
  if(drink)return drink;
  if(tired&&b.hydration>=15)return refuge(world,citizen,true);
  if(eat)return eat;
  if(thirsty||hungry){
    const targetPosition=explorationTarget(world,citizen);
    return {source:'reflex',concepts:[],actions:[{type:'MOVE',durationMinutes:5,
      targetPosition,purpose:'biological_need',concepts:[]}]};
  }
  if(ambient<5||ambient>36)return refuge(world,citizen,false);
  return null;
}

function nearestKnownResourcePlan(world,citizen,type,terminal){
  const kg=type==='water'?.7:.3;
  const held=holderCandidates(world,citizen.id).find(o=>availableRation(o,citizen.id,type,kg)&&
    knowsEntity(citizen,o.id)&&recentFailure(citizen,terminal,o.id,world.clock.worldMinute)<.5);
  if(held)return {source:'reflex',concepts:[],actions:[{type:terminal,targetId:held.id,
    durationMinutes:5,purpose:'biological_need',concepts:[]}]};
  let d=null,score=Infinity;
  for(const source of world.resourceDeposits){
    if(source.type!==type||!(source.quantity>=kg)||!knows(citizen,resourceConceptId(source)))continue;
    const cost=dist(citizen.position,source.position)+
      recentFailure(citizen,terminal,source.id,world.clock.worldMinute)*150;
    if(cost<score){d=source;score=cost;}
  }
  if(!d)return null;
  const distance=dist(citizen.position,d.position),concept=resourceConceptId(d);
  const common={targetId:d.id,purpose:'biological_need',concepts:[concept]};
  const actions=[];
  if(distance>1)actions.push({...common,type:'MOVE',durationMinutes:Math.max(2,Math.ceil(distance*2)),targetPosition:d.position});
  actions.push({...common,type:terminal,durationMinutes:5});
  return {source:'reflex',concepts:[concept],actions};
}

export function localDeliberation(world,citizen,at=world.clock.worldMinute){
  return chooseAffordance(world,citizen,at,{includeProgram:true,accept:proposal=>validateCognitiveProposal(world,citizen,proposal).ok});
}

function safePayload(type,p={}){
  if(type==='GATHER')return {quantity:Math.max(.1,Math.min(20,Number(p.quantity)||1))};
  if(['TEACH','COMMUNICATE'].includes(type))return {...cleanPhysicalPayload(p),concept:p.concept?String(p.concept):null,conceptIds:Array.isArray(p.conceptIds)?p.conceptIds.map(String).slice(0,6):[],beliefId:p.beliefId?String(p.beliefId):null,primitiveSignal:['attention','danger','need','point','accept','reject'].includes(p.primitiveSignal)?p.primitiveSignal:null};
  if(type==='PROMISE')return {kindCode:['join','share','access','exchange','care','defend','other'].includes(p.kindCode)?p.kindCode:'other',purposeConcept:p.purposeConcept?String(p.purposeConcept):null};
  if(type==='CLAIM')return {predicateCode:['control','use','possession','boundary','authority_over','stewardship','other'].includes(p.predicateCode)?p.predicateCode:'other',subjectId:p.subjectId?String(p.subjectId):null,purposeConcept:p.purposeConcept?String(p.purposeConcept):null};
  if(type==='EXPERIMENT')return {...cleanPhysicalPayload(p),targetIds:Array.isArray(p.targetIds)?p.targetIds.map(String).slice(0,6):[],methodCode:['observe','compare','stress','heat','combine','measure'].includes(p.methodCode)?p.methodCode:'observe'};
  if(type==='BUILD')return {projectId:p.projectId?String(p.projectId):null,inputObjectIds:Array.isArray(p.inputObjectIds)?p.inputObjectIds.map(String).slice(0,12):[],site:p.site&&Number.isFinite(Number(p.site.x))&&Number.isFinite(Number(p.site.y))?{x:Number(p.site.x),y:Number(p.site.y)}:null,workMinutes:Math.max(15,Math.min(10000,Number(p.workMinutes)||120)),form:['structure','shelter','platform','enclosure','tower','channel'].includes(p.form)?p.form:'structure'};
  if(type==='TRANSFER'||type==='DROP')return {objectId:p.objectId?String(p.objectId):null};
  if(type==='REPAIR')return {materialObjectId:p.materialObjectId?String(p.materialObjectId):null,effortMinutes:Math.max(5,Math.min(1440,Number(p.effortMinutes)||30))};
  if(type==='DESTROY'||type==='DISMANTLE')return {effortMinutes:Math.max(5,Math.min(1440,Number(p.effortMinutes)||45))};
  if(['ASSEMBLE','CUT','DIG','HEAT','COOL','MIX'].includes(type))return {...cleanPhysicalPayload(p),inputObjectIds:Array.isArray(p.inputObjectIds)?p.inputObjectIds.map(String).slice(0,8):[],quantities:Array.isArray(p.quantities)?p.quantities.map(Number).slice(0,8):[],form:['bundle','flat','elongated','hollow','frame','layered','fragmented'].includes(p.form)?p.form:'bundle'};
  return {};
}
export function sanitizeAIProposal(raw){const p=raw&&typeof raw==='object'?raw:{};return {source:'workers-ai',concepts:Array.isArray(p.concepts)?p.concepts.map(String).slice(0,20):[],beliefUpdates:Array.isArray(p.beliefUpdates)?p.beliefUpdates.slice(0,8).map(b=>({stanceCode:['supports','opposes','uncertain','sacred','taboo','causal','identity','normative'].includes(b.stanceCode)?b.stanceCode:'uncertain',conceptIds:Array.isArray(b.conceptIds)?b.conceptIds.map(String).slice(0,8):[],confidence:Math.max(0,Math.min(1,Number(b.confidence)||.5))})):[],actions:Array.isArray(p.actions)?p.actions.slice(0,8).map(a=>{const type=String(a.type||'').toUpperCase();return {type,durationMinutes:Math.max(1,Math.min(1440,Number(a.durationMinutes)||10)),targetId:a.targetId?String(a.targetId):null,targetPosition:a.targetPosition&&Number.isFinite(Number(a.targetPosition.x))&&Number.isFinite(Number(a.targetPosition.y))?{x:Number(a.targetPosition.x),y:Number(a.targetPosition.y)}:null,purpose:['survival','explore','cooperate','care','experiment','construct','defend','communicate','self_directed'].includes(a.purpose)?a.purpose:'self_directed',concepts:Array.isArray(a.concepts)?a.concepts.map(String).slice(0,12):[],payload:safePayload(type,a.payload)};}):[]};}
export function isSafeReflexProposal(proposal){return proposal.actions.every(a=>SAFE_REFLEX_ACTIONS.has(a.type));}
