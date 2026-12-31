import {settleAction} from './development.js';
import {bodySnapshot,rememberAction,publicCivilization} from './civilization.js';
import {withDecisionObjects} from './decision-objects.js';
import {compactOperationalState} from './operational-state.js';
import {activeKnowledgeCount,recentKnowledge,knowledgeStorage,knowledgeSnapshotValue} from './knowledge-storage.js';
import {temporaryShelters} from './terrain.js';
import {worldMinuteAt} from './clock.js';
import {advanceEnvironment} from './environment.js';
import {advanceBody,killCitizen,restoreHydration,restoreCalories} from './biology.js';
import {completeDueActions,activeAction,startAction,positionAt,planningQuantum} from './actions.js';
import {learn,knows,knowsEntity} from './epistemics.js';
import {recordMemory,decayMemories} from './memory.js';
import {appendEvent} from './ledger.js';
import {hash32,stableId} from './rng.js';
import {survivalFallback,localDeliberation,validateCognitiveProposal,applyAcceptedPlan,continuePlan} from './cognition.js';
import {classifyHistory,why as whyEvent,publicEventPayload,publicPhysicalReceipt,publicDialogue} from './observer.js';
import {observeObject,perceiveObjects,perceiveResources,perceiveStructures} from './perception.js';
import {advancePregnancies,conceive} from './reproduction.js';
import {advanceDisease} from './disease.js';
import {communicate,coinSignal} from './language.js';
import {shareBelief} from './beliefs.js';
import {makeCommitment,makeClaim,maybeFormOrganization,updateRelationship} from './society.js';
import {runExperiment,applyConstructionWork,beginEmpiricalConstruction,prototypeEvidence} from './artifacts.js';
import {transferObject,transformMaterials,objectMass,availableRation,advanceDecomposition} from './materials.js';
import {ageCognitionDebt,ensureCognitionState,recordAffordanceOutcome} from './cognition-state.js';
import {settleNeuralDecision} from './neural-brain.js';
import {recordStrategyOutcome} from './strategy.js';
import {queueCognition} from './cognition-queue.js';
import {advanceLivingWorld,constructionNeedStillOpen,constructionPhase,publicLivingWorld,recordHarvest,recordSpatialObservation,recordStructureUse,reputationSummary,structureUseSummary} from './living-world.js';
import {advanceDestructionState,applyDestruction,applyRepair,createGrievance,publicGrievances} from './destruction.js';
import {authorProgram,craftWorkshopDevice,maybeLearnRoutineFromExperience,programSummary,recordProgramOutcome} from './programming.js';
import {executePhysicalOperations} from './physical-operations.js';
import {publicProgrammableAge} from './programmable-age.js';
import {worldPresentation} from './world-kernel.js';
import {hasPhysicalPayload,physicalActionView} from './physical-actions.js';
import {knownProcedure,rememberProcedure,recordProcedureOutcome,learnProcedure,teachProcedure,modifyProcedure,decayProcedureKnowledge,procedureSummary} from './procedures.js';

function dist(a,b){return Math.hypot(a.x-b.x,a.y-b.y);}
function* perceiveLocal(world,citizen,at,positions,shelters,profileOffset){
  const position=positions.get(citizen.id);
  const resources=perceiveResources(world,citizen,at,null,position);
  if(profileOffset)yield ['profile:resources',profileOffset];
  const structures=perceiveStructures(world,citizen,at,null,position,shelters);
  if(profileOffset)yield ['profile:structures',profileOffset];
  const discoveries=[...resources,...structures];
  perceiveObjects(world,citizen,at,null,position,{passive:true});
  if(profileOffset)yield ['profile:objects',profileOffset];
  if(discoveries.length)queueCognition(world,citizen,'discovery',.65,at,discoveries[0]);for(const other of world.citizens){if(other.id===citizen.id||!other.alive)continue;const otherPosition=positions.get(other.id);if(dist(position,otherPosition)>8)continue;
  const life=citizen.cognition?.life;
  if(life&&typeof life==='object'&&life.latestEncounter?.minute!==at)
    life.latestEncounter={otherId:other.id,minute:at};
  recordSpatialObservation(citizen,other.id,otherPosition,at,'citizen');if(!knowsEntity(citizen,other.id)){citizen.knownEntityIds.push(other.id);queueCognition(world,citizen,'encounter',.5,at,other.id);recordMemory(citizen,{kind:'episodic',content:{encounter:other.id},source:{kind:'observation'},confidence:.9,salience:.45,worldMinute:at});}}
  if(profileOffset)yield ['profile:social',profileOffset];
}
function runReflex(world,citizen,at){
  if(!citizen.alive||citizen.currentActionId)return;
  let proposal;
  try{
    proposal=survivalFallback(world,citizen,at)||localDeliberation(world,citizen,at);
  }catch(error){
    appendEvent(world,'LOCAL_COGNITION_DEFERRED',citizen.id,{
      error:String(error?.message||error).slice(0,160),fallback:'OBSERVE'
    },[],at);
  }
  if(proposal){
    try{
      applyAcceptedPlan(world,citizen,proposal,at);
      return;
    }catch(error){
      appendEvent(world,'LOCAL_PLAN_REJECTED',citizen.id,{
        error:String(error?.message||error).slice(0,160),fallback:'OBSERVE'
      },[],at);
    }
  }
  // If even the safe action fails, the alarm handler must see the error.
  if(!citizen.currentActionId){
    const quantum=planningQuantum(world);
    const duration=Number.isSafeInteger(quantum)&&quantum>10&&quantum<=30?
      Math.ceil((at+10)/quantum)*quantum-at:10;
    startAction(world,citizen,{type:'OBSERVE',durationMinutes:duration,purpose:'orientation'},at);
  }
}
function gather(world,c,a,at){
  const d=world.resourceDeposits.find(x=>x.id===a.targetId);
  if(!d||!(d.quantity>0))throw new Error('gather_source_unavailable');
  const q=Math.min(Math.max(.1,Number(a.payload?.quantity)||1),d.quantity);
  // Repeated harvests add homogeneous matter to a compatible personal stack.
  // Existing objects and their original provenance remain intact; each harvest
  // still gets its own causal receipt. Processed/reserved matter never absorbs it.
  let o=world.objects.find(x=>x.kind==='gathered_material'&&x.holderId===c.id&&
    x.material===d.type&&x.massPerUnitKg===1&&x.condition===1&&
    !x.reservedProjectId&&!x.burning&&!x.geometry&&x.properties==null&&
    x.temperatureC==null&&x.provenance?.type==='GATHERED'&&x.provenance.depositId===d.id);
  const previousCause=o?.lastPhysicalEventId||o?.provenance?.actionId;
  d.quantity-=q;recordHarvest(world,d,q,at);
  if(o){o.quantity+=q;o.position={...c.position};}
  else{
    o={id:stableId('obj',d.id,c.id,world.objects.length,at),kind:'gathered_material',material:d.type,
      quantity:q,massPerUnitKg:1,properties:null,holderId:c.id,position:{...c.position},condition:1,
      provenance:{type:'GATHERED',depositId:d.id,actionId:a.id}};
    world.objects.push(o);
  }
  if(!c.possessions.includes(o.id))c.possessions.push(o.id);
  if(!knowsEntity(c,o.id))c.knownEntityIds.push(o.id);
  const causes=previousCause?[a.id,previousCause]:[a.id];
  const event=appendEvent(world,'RESOURCE_GATHERED',c.id,{objectId:o.id,depositId:d.id,quantity:q},causes,at);
  o.lastPhysicalEventId=event.id;
}
function consumeRation(world,c,a,type,amount,restore,at){
  const d=world.resourceDeposits.find(x=>x.id===a.targetId&&x.type===type);
  const object=d?null:world.objects.find(o=>o.id===a.targetId&&availableRation(o,c.id,type,amount));
  if(d&&d.quantity>=amount)d.quantity-=amount;
  else if(object)object.quantity=Math.max(0,object.quantity-amount/(Number(object.massPerUnitKg)||1));
  else throw new Error('consumption_source_unavailable');
  world.environment.metabolicMatterKg=(world.environment.metabolicMatterKg||0)+amount;
  restore(c);
  const source=d?{depositId:d.id}:{objectId:object.id};
  const event=appendEvent(world,type==='water'?'DRANK_RESOURCE':'ATE_RESOURCE',c.id,
    {...source,quantity:amount},[a.id,object?.lastPhysicalEventId].filter(Boolean),at);
  if(object)object.lastPhysicalEventId=event.id;
}
function pickup(world,c,a,at){
  const o=world.objects.find(x=>x.id===a.targetId&&x.quantity>0&&(x.holderId===null||x.holderId===undefined));
  if(!o||!o.position)throw new Error('pickup_target_unavailable');
  if(dist(c.position,o.position)>2.5)throw new Error('pickup_target_too_far');
  observeObject(world,c,o,at);
  o.holderId=c.id;o.position={...c.position};c.possessions??=[];if(!c.possessions.includes(o.id))c.possessions.push(o.id);
  appendEvent(world,'OBJECT_PICKED_UP',c.id,{objectId:o.id},[],at);return o;
}
function drop(world,c,a,at){
  const id=a.payload?.objectId,o=world.objects.find(x=>x.id===id&&x.holderId===c.id&&x.quantity>0);
  if(!o)throw new Error('drop_object_unavailable');
  o.holderId=null;o.position={...c.position};c.possessions=(c.possessions||[]).filter(x=>x!==o.id);
  appendEvent(world,'OBJECT_DROPPED',c.id,{objectId:o.id,position:o.position},[],at);return o;
}
function genericTransform(world,c,a,at){const ids=a.payload?.inputObjectIds||[];if(!ids.length)return null;const quantities=a.payload?.quantities||[];const consume=[];let total=0;for(let i=0;i<ids.length;i++){const o=world.objects.find(x=>x.id===ids[i]&&x.holderId===c.id);if(!o)continue;const q=Math.max(.01,Math.min(Number(quantities[i])||o.quantity,o.quantity));consume.push({objectId:o.id,quantity:q});total+=q*o.massPerUnitKg;}if(!consume.length||total<=0)return null;return transformMaterials(world,c,{consume,output:{material:'composite',quantity:total,massPerUnitKg:1,kind:a.payload?.form||'artifact'},process:a.type.toLowerCase()},at);}
function build(world,citizen,action,at){
  const payload=action.payload||{},workMinutes=action.endsWorldMinute-action.startedWorldMinute;
  if(payload.projectId)return applyConstructionWork(world,citizen,payload.projectId,payload.workMinutes||workMinutes,at);
  const ids=payload.inputObjectIds||[];
  if(!ids.length||!payload.site||!(action.concepts||[]).length)return null;
  const evidence=payload.demandEvidence||null;
  const initiativeEvidence=payload.initiative==='material_trial'?prototypeEvidence(world,citizen,ids):null;
  if(!initiativeEvidence&&!constructionNeedStillOpen(world,evidence,at))
    throw new Error(evidence?'construction_demand_resolved':'construction_demand_evidence_required');
  const project=beginEmpiricalConstruction(world,citizen,{concepts:action.concepts,inputObjectIds:ids,
    workMinutes:payload.workMinutes||120,form:payload.form||'structure',site:payload.site,
    whySummary:payload.reasonSummary||null,reasonConceptIds:payload.reasonConceptIds||action.concepts,demandEvidence:evidence,
    // Preserve trial provenance even when losing the old shelter also establishes demand.
    initiativeEvidence:initiativeEvidence||prototypeEvidence(world,citizen,ids)},at);
  payload.projectId=project.id;
  return applyConstructionWork(world,citizen,project.id,workMinutes,at);
}

function primitiveCommunicate(world,c,a,at){const t=world.citizens.find(x=>x.id===a.targetId&&x.alive);if(!t)return;const signal=a.payload?.primitiveSignal;if(signal&&c.language.primitiveSignals.includes(signal)){appendEvent(world,'COMMUNICATION',c.id,{receiverId:t.id,primitiveSignal:signal},[a.id],at);recordMemory(t,{kind:'episodic',content:{primitiveSignal:signal,from:c.id},source:{kind:'communication'},confidence:.9,salience:.7,worldMinute:at});updateRelationship(world,c,t.id,{familiarity:.015},at);updateRelationship(world,t,c.id,{familiarity:.02},at);return;}if(a.payload?.beliefId){shareBelief(world,c,t,a.payload.beliefId,at);updateRelationship(world,c,t.id,{familiarity:.025,trust:.005},at);updateRelationship(world,t,c.id,{familiarity:.03},at);return;}const concepts=(a.payload?.conceptIds?.length?a.payload.conceptIds:[a.payload?.concept]).filter(Boolean).filter(x=>knows(c,x));if(concepts.length){const before=activeKnowledgeCount(t),tokens=concepts.map(x=>coinSignal(world,c,x,at));const result=communicate(world,c,t,{concepts,tokens},at);updateRelationship(world,c,t.id,{familiarity:.02},at);updateRelationship(world,t,c.id,{familiarity:.025},at);if(activeKnowledgeCount(t)>before)queueCognition(world,t,'new_concept',.72,at,result.receiverInterpretations.find(Boolean));}}
function resolvePhysicalAction(world,c,a,at){
  const p=a.payload;let procedure=p.procedureId?knownProcedure(world,c,p.procedureId):null;
  if(p.procedureId&&!procedure)throw new Error('procedure_not_known');
  if(p.variantOfProcedureId){procedure=modifyProcedure(world,c,p.variantOfProcedureId,p.operations,at);p.procedureId=procedure.id;}
  let receipt;
  try{receipt=executePhysicalOperations(world,c,procedure?.operations||p.operations,{inputObjectIds:p.inputObjectIds,actionId:a.id,procedureId:procedure?.id||null,at,workMinutes:Math.min(1440,a.endsWorldMinute-a.startedWorldMinute)});}
  catch(error){if(procedure)recordProcedureOutcome(world,c,procedure.id,{ok:false,reason:String(error.message).slice(0,120)},at);throw error;}
  a.physicalReceiptId=receipt.id;a.physicalEventId=receipt.eventId;
  // Physical truth has committed. Memory capacity must never turn successful
  // matter transformations into a reported physical failure.
  try{
    const remembered=procedure?recordProcedureOutcome(world,c,procedure.id,{ok:true,receipt},at):rememberProcedure(world,c,receipt,at);
    a.payload.procedureId=remembered.id;
    for(const id of receipt.observerIds){const observer=world.citizens.find(x=>x.id===id);if(!observer?.alive)continue;try{learnProcedure(world,observer,remembered.id,{kind:'observation',from:c.id,eventId:receipt.eventId,confidence:.4},at);}catch{}}
  }catch(error){appendEvent(world,'PROCEDURE_MEMORY_DEFERRED',c.id,{receiptId:receipt.id,reason:String(error.message).slice(0,120)},[receipt.eventId],at);}
  queueCognition(world,c,'material_event',.7,at,receipt.eventId);
  return receipt;
}
function resolveWorkshopAction(world,citizen,action,at){
  const {code,...recipe}=action.payload||{};
  try{
    const device=craftWorkshopDevice(world,citizen,{...recipe,code},at);
    recipe.deviceId=device.id;
  }finally{
    action.payload=recipe;
    const plan=citizen.plans.find(item=>item.id===action.planId);
    const planned=plan?.actions[plan.cursor];
    if(planned?.type==='WORKSHOP')planned.payload=recipe;
  }
}
function resolveAction(world,a,at){const c=world.citizens.find(x=>x.id===a.actorId);if(!c||!c.alive)return;if(a.type==='WORKSHOP'){resolveWorkshopAction(world,c,a,at);return;}if(a.type==='PROGRAM'){authorProgram(world,c,a.payload?.sourcePlanId,at);return;}if(hasPhysicalPayload(a))return resolvePhysicalAction(world,c,a,at);if(a.type==='DRINK')consumeRation(world,c,a,'water',.7,x=>restoreHydration(x,30),at);else if(a.type==='EAT')consumeRation(world,c,a,'food',.3,x=>restoreCalories(x,25),at);else if(a.type==='GATHER')gather(world,c,a,at);else if(a.type==='PICKUP')pickup(world,c,a,at);else if(a.type==='DROP')drop(world,c,a,at);else if(a.type==='DESTROY'||a.type==='DISMANTLE')return applyDestruction(world,c,a.targetId,{mode:a.type,effortMinutes:a.payload?.effortMinutes||a.endsWorldMinute-a.startedWorldMinute},at);else if(a.type==='REPAIR')applyRepair(world,c,a.targetId,a.payload?.materialObjectId,{effortMinutes:a.payload?.effortMinutes||a.endsWorldMinute-a.startedWorldMinute},at);else if(a.type==='TEACH'&&a.payload?.procedureId){const target=world.citizens.find(x=>x.id===a.targetId&&x.alive);if(!target)throw new Error('procedure_receiver_unavailable');teachProcedure(world,c,target,a.payload.procedureId,{actionId:a.id,imperfect:Boolean(a.payload.imperfect)},at);updateRelationship(world,c,target.id,{familiarity:.02,trust:.01},at);updateRelationship(world,target,c.id,{familiarity:.03,trust:.025},at);}else if(a.type==='TEACH'){const target=world.citizens.find(x=>x.id===a.targetId&&x.alive),concept=a.payload?.concept;if(target&&concept&&knows(c,concept)){const known=knows(target,concept);learn(target,concept,{kind:'teaching',from:c.id,eventId:a.id},.65,at);appendEvent(world,'CONCEPT_TAUGHT',c.id,{receiverId:target.id,conceptId:concept},[a.id],at);updateRelationship(world,c,target.id,{familiarity:.02,trust:.01},at);updateRelationship(world,target,c.id,{familiarity:.03,trust:.025},at);if(!known)queueCognition(world,target,'new_concept',.72,at,a.id);}}else if(a.type==='COMMUNICATE')primitiveCommunicate(world,c,a,at);else if(a.type==='PROMISE'){const t=world.citizens.find(x=>x.id===a.targetId&&x.alive);const cm=makeCommitment(world,c,{kind:a.payload?.kindCode||'other',counterpartyId:a.targetId,terms:{purposeConcept:a.payload?.purposeConcept||null}},at);if(t){updateRelationship(world,c,t.id,{familiarity:.02,obligation:.03},at);updateRelationship(world,t,c.id,{familiarity:.01},at);if(cm.kind==='join')maybeFormOrganization(world,c,t,a.payload?.purposeConcept,at);}}else if(a.type==='CLAIM')makeClaim(world,c,{subject:a.payload?.subjectId||a.targetId||c.id,predicate:a.payload?.predicateCode||'other',purposeConcept:a.payload?.purposeConcept||null},at);else if(a.type==='EXPERIMENT'){const experiment=runExperiment(world,c,{inputConcepts:a.concepts||[],targetIds:a.payload?.targetIds||[],method:a.payload?.methodCode||'observe'},at);if(experiment.discoveredConceptIds.length)queueCognition(world,c,'experiment_success',.78,at,experiment.id);}else if(a.type==='BUILD'){const project=build(world,c,a,at);if(project?.status==='completed')queueCognition(world,c,'construction_completed',.9,at,project.id);}else if(a.type==='TRANSFER'&&a.payload?.objectId&&a.targetId){transferObject(world,a.payload.objectId,a.targetId,at);const target=world.citizens.find(x=>x.id===a.targetId&&x.alive);if(target){updateRelationship(world,c,target.id,{familiarity:.02,trust:.018,affection:.008},at);updateRelationship(world,target,c.id,{familiarity:.025,trust:.025,affection:.012},at);}}else if(['CUT','DIG','HEAT','COOL','MIX','ASSEMBLE'].includes(a.type)){const object=genericTransform(world,c,a,at);if(object)queueCognition(world,c,'material_event',.64,at,object.id);}else if(a.type==='CARE'){const t=world.citizens.find(x=>x.id===a.targetId&&x.alive);if(t&&c.body.calories>15){c.body.calories-=2;restoreCalories(t,8);restoreHydration(t,5);appendEvent(world,'CARE_GIVEN',c.id,{targetId:t.id},[a.id],at);updateRelationship(world,c,t.id,{affection:.035,trust:.02},at);updateRelationship(world,t,c.id,{affection:.045,trust:.05},at);}}else if(a.type==='ATTACK'){const t=world.citizens.find(x=>x.id===a.targetId&&x.alive);if(t){const harm=4+Math.round(c.psychology.aggression*12);t.body.health=Math.max(0,t.body.health-harm);t.body.injuries.push({source:a.id,severity:harm/100,worldMinute:at});const event=appendEvent(world,'VIOLENCE',c.id,{against:t.id,harm},[a.id],at);createGrievance(world,t.id,c.id,{targetId:t.id,severity:Math.min(.8,harm/25),causeId:event.id,kind:'violence'},at);updateRelationship(world,c,t.id,{trust:-.08,affection:-.06},at);updateRelationship(world,t,c.id,{trust:-.16,affection:-.12,fear:.18},at);queueCognition(world,c,'conflict',.88,at,event.id);queueCognition(world,t,'conflict',.95,at,event.id);if(t.body.health<=0)killCitizen(world,t,'trauma',at);}}else if(a.type==='REPRODUCE'){const t=world.citizens.find(x=>x.id===a.targetId&&x.alive);if(t){try{const pregnancy=conceive(world,c,t,at);queueCognition(world,c,'reproduction',.76,at,pregnancy.id);queueCognition(world,t,'reproduction',.76,at,pregnancy.id);}catch{}}}}
export function nextWorldBoundary(world,cursor,target){let next=Math.min(target,cursor+30);for(const a of world.actions)if(a.status==='active'&&a.endsWorldMinute>cursor)next=Math.min(next,a.endsWorldMinute);for(const c of world.citizens){const due=c.body.pregnancy?.dueWorldMinute;if(due>cursor)next=Math.min(next,due);}return Math.max(cursor+1,next);}
function* stepSegment(world,from,to,environmentStep,batch,profileEvery){
  environmentStep(world,from,to);const delta=to-from;advanceDecomposition(world,delta,to);advanceLivingWorld(world,from,to);advanceDestructionState(world,to);decayProcedureKnowledge(world,from,to);
  const actions=new Map();
  for(const a of world.actions)if(a.status==='active'&&!actions.has(a.id))actions.set(a.id,a);
  const positions=new Map(world.citizens.map(c=>{const action=actions.get(c.currentActionId);return [c.id,action?.type==='MOVE'?positionAt(c,action,to):c.position];}));
  // Exposure and perception share shelter candidates until actions mutate objects.
  const shelters=temporaryShelters(world);
  const dense=world.objects.length>=8192;
  let processed=0;
  const completionBodies=new Map();
  for(const c of world.citizens){
    if(batch!==Infinity&&c.alive&&processed++%batch===0)yield ['perception',processed];
    const profileOffset=batch!==Infinity&&c.alive&&profileEvery>0&&(processed-1)%profileEvery===0?processed:0;
    advanceBody(world,c,delta,shelters);
    advanceDisease(world,c,from,to);
    if(!c.alive)continue;
    const action=actions.get(c.currentActionId);
    // Sleep and travel update the body in completeDueActions, before
    // resolution. Capture only those inputs here to exclude later contacts.
    if(action&&action.endsWorldMinute<=to&&(action.type==='SLEEP'||action.type==='MOVE'))
      completionBodies.set(action.id,bodySnapshot(c));
    recordStructureUse(world,c,positions.get(c.id),delta,to,shelters,action??null);
    ageCognitionDebt(c,delta);
    decayMemories(c,to);
    if(profileOffset)yield ['profile:body',profileOffset];
    // Stagger background scans by citizen, including boundaries that span
    // their slot. Always refresh before a choice or action completion.
    const phase=dense?hash32(c.id)%5:0;
    if(!dense||!action||action.endsWorldMinute<=to||
       Math.floor((from+phase)/5)!==Math.floor((to+phase)/5))
      yield* perceiveLocal(world,c,to,positions,shelters,profileOffset);
    if(c.body.health<=0)killCitizen(world,c,'disease_or_biology',to);
  }
  advancePregnancies(world,to);world.clock.worldMinute=to;
  const completed=completeDueActions(world,to);
  let planningObjects={};
  processed=0;
  for(const action of completed){
    if(batch!==Infinity&&processed++%batch===0)yield ['resolve',processed];
    const citizen=world.citizens.find(item=>item.id===action.actorId);
    const plan=action.planId?citizen?.plans.find(item=>item.id===action.planId):null;
    const before=completionBodies.get(action.id)??bodySnapshot(citizen);
    let resolved=true,continued=false,failureReason=null;
    try{
      // Movement changes positions only. Discard the prior lookup before
      // any other resolution, even if it fails after a partial change.
      if(action.type!=='MOVE'||hasPhysicalPayload(action))planningObjects={};
      const outcome=resolveAction(world,action,action.endsWorldMinute);
      if(citizen?.alive)continued=withDecisionObjects(world,
        ()=>continuePlan(world,citizen,action,action.endsWorldMinute,outcome),planningObjects);
    }
    catch(error){
      resolved=false;failureReason=String(error?.message||error).slice(0,160);
      const event=appendEvent(world,'ACTION_RESOLUTION_FAILED',action.actorId,{actionId:action.id,type:action.type,reason:failureReason},[action.id],action.endsWorldMinute);
      if(citizen?.alive){
        if(plan){plan.status='failed';delete plan.programRun;}
        settleNeuralDecision(citizen,plan,false);
        recordProgramOutcome(world,citizen,plan,false);
        if(plan?.affordanceFamily)recordAffordanceOutcome(citizen,plan.affordanceFamily,{ok:false,reason:failureReason},action.endsWorldMinute);
        recordStrategyOutcome(world,citizen,{ok:false,family:plan?.affordanceFamily||action.type.toLowerCase()},action.endsWorldMinute);
        recordMemory(citizen,{kind:'episodic',content:{actionFailure:{actionId:action.id,type:action.type,reason:failureReason}},source:{kind:'physical_outcome',eventId:event.id},confidence:1,salience:.75,worldMinute:action.endsWorldMinute});
        queueCognition(world,citizen,'physical_action_failed',.85,action.endsWorldMinute,event.id);
      }
    }
    if(citizen?.alive)settleAction(citizen,action,resolved);
    if(citizen?.alive)rememberAction(citizen,action,resolved,before);
    if(resolved&&citizen?.alive&&!continued&&plan?.status!=='interrupted'){
      settleNeuralDecision(citizen,plan,true);
      recordProgramOutcome(world,citizen,plan,true);
      if(plan?.affordanceFamily){recordAffordanceOutcome(citizen,plan.affordanceFamily,{ok:true},action.endsWorldMinute);maybeLearnRoutineFromExperience(world,citizen,plan.affordanceFamily,action.endsWorldMinute);}
      recordStrategyOutcome(world,citizen,{ok:true,family:plan?.affordanceFamily||action.type.toLowerCase()},action.endsWorldMinute);
      queueCognition(world,citizen,'plan_completed',.42,action.endsWorldMinute,action.id);
    }
  }
  processed=0;
  const decisionBatch=batch===Infinity?Infinity:Math.min(3,batch);
  for(const c of world.citizens)if(c.alive&&!c.currentActionId){
    if(decisionBatch!==Infinity&&processed++%decisionBatch===0)yield ['plan',processed];
    withDecisionObjects(world,()=>runReflex(world,c,to),planningObjects);
    if(decisionBatch!==Infinity&&profileEvery>0&&(processed-1)%profileEvery===0)yield ['profile:plan',processed];
  }
}

// A large boundary may contain many simultaneous decisions. The writer
// holds its mutation lock across every yield. Local replay drains the exact
// same steps synchronously and never exposes partial state to the Observer.
export function advanceWorldTo(world,nowMs=Date.now(),options={}){
  const steps=advanceWorldSteps(world,nowMs,options);
  let result=steps.next();
  while(!result.done)result=steps.next();
  return result.value;
}
export function* advanceWorldSteps(world,nowMs,{maxSegments=Infinity,environmentStep=advanceEnvironment,batch=Infinity,profileEvery=0}={}){
  compactOperationalState(world);
  const target=worldMinuteAt(world,nowMs);
  let cursor=world.clock.worldMinute,segments=0;
  if(target<=cursor)return world;
  while(cursor<target&&segments<maxSegments){
    const next=nextWorldBoundary(world,cursor,target);
    yield* stepSegment(world,cursor,next,environmentStep,batch,profileEvery);compactOperationalState(world);
    cursor=next;segments++;
  }
  for(const c of world.citizens){
    const last=c.cognition.lastReflectionMinute;
    if(cursor===target&&c.alive&&(last===null||cursor-last>=10080)){
      queueCognition(world,c,'reflection',.2,cursor);c.cognition.lastReflectionMinute=cursor;
    }
  }
  return world;
}
export function createHumanAvatar(world,{externalId,displayName=null,massKg=70},at=world.clock.worldMinute){if(world.citizens.some(c=>c.externalId===externalId))return world.citizens.find(c=>c.externalId===externalId);if(world.reserves.observerEmbodimentKg<massKg)throw new Error('embodiment_reserve_depleted');world.reserves.observerEmbodimentKg-=massKg;const id=stableId('human',externalId),genome={metabolism:1,immuneResilience:1,physicalCapacity:1,sensorySensitivity:1,fertility:.75,lifespanYears:82,temperamentBias:0};const c={id,kind:'HUMAN_LINKED',selfName:null,observerDisplayName:displayName,externalId,birthWorldMinute:at,deathWorldMinute:null,alive:true,position:{x:50,y:50},genome,body:{massKg,hydration:92,calories:92,sleepPressure:5,temperatureC:36.6,health:100,injuries:[],diseases:[],fertility:.75,pregnancy:null,reproductiveRole:'non_gestating',ageMinutes:25*525600,alive:true},psychology:{curiosity:.6,riskTolerance:.5,socialDrive:.6,aggression:.2,empathy:.6,noveltySeeking:.6,stress:0,fear:0,attachment:.2,confidence:.5},knowledge:[],memories:[],knownEntityIds:[id],skills:{},language:{primitiveSignals:['attention','danger','need','point','accept','reject'],lexicon:{},heard:{},grammarPatterns:{}},relationships:{},beliefs:[],possessions:[],goals:[],activeGoal:null,plans:[],currentActionId:null,commitments:[],programs:[],cognition:{lastReflectionMinute:null,pending:true,reason:'arrival'}};ensureCognitionState(c,at);world.citizens.push(c);const event=appendEvent(world,'HUMAN_AVATAR_EMBODIED',c.id,{massKg,source:'OBSERVER_EMBODIMENT_RESERVE'},[],at);queueCognition(world,c,'arrival',.95,at,event.id);return c;}
export function submitHumanIntent(world,citizenId,intent,at=world.clock.worldMinute){const c=world.citizens.find(x=>x.id===citizenId&&x.kind==='HUMAN_LINKED');if(!c||!c.alive)throw new Error('human_avatar_unavailable');world.privateHumanIntents[c.id]={intent:String(intent||'').slice(0,2000),worldMinute:at};const event=appendEvent(world,'EXTERNAL_DIRECTION_RECEIVED',c.id,{hasDirection:true},[],at);queueCognition(world,c,'human_direction',1,at,event.id);return {citizenId:c.id,queued:true};}
export function acceptCognitiveProposal(world,citizenId,proposal,at=world.clock.worldMinute){const c=world.citizens.find(x=>x.id===citizenId);if(!c||!c.alive)throw new Error('citizen_unavailable');const v=validateCognitiveProposal(world,c,proposal);if(!v.ok)throw new Error(v.reason);appendEvent(world,'COGNITIVE_PLAN_ACCEPTED',c.id,{conceptIds:proposal.concepts||[],actionTypes:(proposal.actions||[]).map(x=>x.type),contextKnowledgeCount:activeKnowledgeCount(c)},[],at);return applyAcceptedPlan(world,c,proposal,at);}
const PUBLIC_OBSERVER_LIMITS=Object.freeze({
  knowledge:28,
  lexicon:32,
  knownEntities:64,
  relationships:32,
  possessions:64,
});
function publicKnowledgeView(citizen){
  const count=activeKnowledgeCount(citizen);
  if(citizen.kind==='HUMAN_LINKED')return {count};
  const limit=PUBLIC_OBSERVER_LIMITS.knowledge;
  const items=(knowledgeStorage(citizen.knowledge)?.recentSnapshots(limit)??recentKnowledge(citizen,limit))
    .map(view=>{const entry=knowledgeSnapshotValue(view);
      return {concept:entry.concept,confidence:entry.confidence,
        provenance:entry.provenance?.map(source=>({...source}))};});
  return count<=PUBLIC_OBSERVER_LIMITS.knowledge?items:{count,items};
}
function publicLexiconView(language){
  const entries=Object.entries(language?.lexicon||{});
  return {
    lexicon:Object.fromEntries(entries.length<=PUBLIC_OBSERVER_LIMITS.lexicon?entries:entries.slice(-PUBLIC_OBSERVER_LIMITS.lexicon)),
    count:entries.length,
  };
}
function relationshipScore(value){
  return Math.max(Math.abs(Number(value?.trust)||0),Math.abs(Number(value?.affection)||0),Math.abs(Number(value?.fear)||0),Math.abs(Number(value?.obligation)||0),Math.abs(Number(value?.familiarity)||0));
}
function publicRelationshipView(citizen){
  const entries=Object.entries(citizen.relationships||{});
  if(entries.length<=PUBLIC_OBSERVER_LIMITS.relationships)return {relationships:Object.fromEntries(entries),count:entries.length};
  entries.sort((a,b)=>relationshipScore(b[1])-relationshipScore(a[1])||a[0].localeCompare(b[0]));
  return {relationships:Object.fromEntries(entries.slice(0,PUBLIC_OBSERVER_LIMITS.relationships)),count:entries.length};
}
function publicCitizenBoundedViews(citizen){
  const lexicon=publicLexiconView(citizen.language);
  const relationships=publicRelationshipView(citizen);
  const known=Array.isArray(citizen.knownEntityIds)?citizen.knownEntityIds:[];
  const possessions=Array.isArray(citizen.possessions)?citizen.possessions:[];
  return {
    knowledge:publicKnowledgeView(citizen),
    language:{primitiveSignals:citizen.language?.primitiveSignals||[],lexicon:lexicon.lexicon,lexiconCount:lexicon.count},
    knownEntityIds:known.length<=PUBLIC_OBSERVER_LIMITS.knownEntities?[...known]:known.slice(-PUBLIC_OBSERVER_LIMITS.knownEntities),
    knownEntityCount:known.length,
    relationships:relationships.relationships,
    relationshipCount:relationships.count,
    possessions:possessions.length<=PUBLIC_OBSERVER_LIMITS.possessions?[...possessions]:possessions.slice(-PUBLIC_OBSERVER_LIMITS.possessions),
    possessionCount:possessions.length,
  };
}

function publicCitizen(world,c,at){
  const action=activeAction(world,c),procedures=procedureSummary(world,c);
  return {
    ...(c.systemRecovery?.returned?{returned:c.systemRecovery.returned}:{}),
    ...(Number.isSafeInteger(c.cognition?.life?.since)?{lifeSince:c.cognition.life.since}:{}),
    id:c.id,kind:c.kind,selfName:c.selfName,observerDisplayName:c.kind==='HUMAN_LINKED'?c.observerDisplayName:null,
    alive:c.alive,birthWorldMinute:c.birthWorldMinute,deathWorldMinute:c.deathWorldMinute,
    position:action?positionAt(c,action,at):c.position,
    body:{
      hydration:c.body.hydration,calories:c.body.calories,sleepPressure:c.body.sleepPressure,health:c.body.health,
      ageMinutes:c.body.ageMinutes,temperatureC:c.body.temperatureC,exposure:c.body.exposure||null,
      reproductiveRole:c.body.reproductiveRole||null,
      pregnancy:c.body.pregnancy?{dueWorldMinute:c.body.pregnancy.dueWorldMinute}:null,
      diseases:c.body.diseases.length,injuries:c.body.injuries.length,
    },
    psychology:c.psychology,skills:c.skills||{},reputation:reputationSummary(c),...publicCitizenBoundedViews(c),
    programs:programSummary(c),procedures,procedureCount:procedures.filter(p=>p.active).length,
    parentIds:c.parentIds||[],caregiverIds:c.caregiverIds||[],activeGoal:c.activeGoal,
    currentAction:action?{
      ...physicalActionView(world,c,action,at),
      id:action.id,type:action.type,purpose:action.purpose,startedWorldMinute:action.startedWorldMinute,
      endsWorldMinute:action.endsWorldMinute,fromPosition:action.fromPosition,targetPosition:action.targetPosition,
      targetId:action.targetId,path:action.path||null,physics:action.physics||null,
    }:null,
  };
}

function publicObject(o){
  if(!(o.quantity>0))return undefined;
  return {
    id:o.id,kind:o.kind,material:o.material||null,quantity:o.quantity,massPerUnitKg:o.massPerUnitKg,
    holderId:o.holderId,position:o.position,condition:o.condition,properties:o.properties||null,
    temperatureC:o.temperatureC??null,burning:Boolean(o.burning),geometry:o.geometry||null,...(o.faces?{faces:o.faces}:{}),
    lastPhysicalEventId:o.lastPhysicalEventId||null,...(o.workshop?{workshop:{...o.workshop}}:{}),provenance:o.provenance,
  };
}

function* publicRecords(items,project){
  for(const item of items){
    const record=project(item);
    if(record!==undefined)yield record;
  }
}

export function publicWorld(world,nowMs=Date.now(),{collect=Array.from}={}){
  const at=world.clock.worldMinute;
  const dialogue=publicDialogue(world),programmableAge=publicProgrammableAge(world);
  const presentation=worldPresentation(world.presentation);
  return {
    version:world.version,
    worldId:world.worldId,
    clock:{...world.clock},
    environment:world.environment,
    citizens:collect(publicRecords(world.citizens,c=>publicCitizen(world,c,at))),
    objects:collect(publicRecords(world.objects,publicObject)),
    resourceDeposits:world.resourceDeposits.map(d=>({id:d.id,type:d.type,quantity:d.quantity,position:d.position})),
    buildings:collect(publicRecords(world.buildings,b=>({
      ...b,
      occupants:world.citizens.filter(c=>c.alive&&Math.hypot(c.position.x-b.position.x,c.position.y-b.position.y)<=1.8).map(c=>c.id),
      use:structureUseSummary(world,b.id,at),
    }))),
    organizations:world.organizations,
    claims:world.claims,
    grievances:publicGrievances(world,at),
    projects:world.projects.map(p=>({...p,phase:constructionPhase(p)})),
    livingWorld:publicLivingWorld(world,at),
    history:classifyHistory(world).entries.slice(0,200),
    ...(dialogue?{dialogue}:{}),
    ...(world.runtime?.lifeArchive?{civilization:publicCivilization(world)}:{}),
    ...(programmableAge?{programmableAge}:{}),
    ...(presentation?{presentation}:{}),
    recentLedger:world.ledger.slice(-80).filter(e=>['PHYSICAL_IMPACT','STRUCTURE_DAMAGED','STRUCTURE_FRACTURED','ENTITY_DAMAGED','ENTITY_DESTROYED','RESOURCE_PATCH_DAMAGED','REPAIR_COMPLETED','GRIEVANCE_CREATED','PROGRAM_CREATED','PROGRAM_TRIGGERED','DEVICE_INVENTED','DEVICE_REPROGRAMMED','DEVICE_PROGRAM_FAILED','PHYSICAL_OPERATIONS_EXECUTED','PROCEDURE_DISCOVERED','PROCEDURE_MODIFIED','PROCEDURE_TRANSMITTED','PROCEDURE_LOST'].includes(e.type)).map(e=>({id:e.id,type:e.type,worldMinute:e.worldMinute,actorId:e.actorId,payload:publicEventPayload(e),causes:e.causes})),
    physicalReceipts:(world.physicalReceipts||[]).slice(-32).map(publicPhysicalReceipt),
    ledgerHead:world.ledgerHead,
  };
}
export function getHistory(world){return classifyHistory(world);}export function getWhy(world,eventId){return whyEvent(world,eventId);}export function markCitizenDead(world,citizenId,cause,at=world.clock.worldMinute){const c=world.citizens.find(x=>x.id===citizenId);if(!c)throw new Error('citizen_not_found');return killCitizen(world,c,cause,at);}
