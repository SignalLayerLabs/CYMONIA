import {developmentBias} from './development.js';
import {rememberedPreference,chosenJourney} from './civilization.js';
import {holderCandidates} from './decision-objects.js';
import {knows,knowsEntity} from './epistemics.js';
import {ensureCognitionState,outcomeModifier} from './cognition-state.js';
import {resourceConceptId,explorationCellKey} from './perception.js';
import {MATERIAL_PROPERTIES} from './materials.js';
import {prototypeEvidence} from './artifacts.js';
import {hash32,stableId} from './rng.js';
import {activeStrategy} from './strategy.js';
import {terrainAt,nearestDryLandPoint,isWaterTerrainKind,isSleepUnsafeTerrainKind} from './terrain.js';
import {constructionDemand,nightPressure,structureUseSummary} from './living-world.js';
import {grievancePressure,strongestGrievance} from './destruction.js';
import {attendedConcepts,knowledgeForEntity as storedKnowledgeForEntity} from './knowledge-storage.js';
import {procedureProposal} from './procedures.js';
import {availablePrograms,programAuthorshipSource,workshopOpportunity,workshopProgram} from './programming.js';
import {neuralActivations,neuralPreference,neuralScratch} from './neural-brain.js';

const clamp01=value=>Math.max(0,Math.min(1,Number(value)||0));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const heldObjects=(world,citizen)=>holderCandidates(world,citizen.id).filter(object=>object.holderId===citizen.id&&object.quantity>0&&!object.reservedProjectId);
const relation=(citizen,targetId)=>citizen.relationships?.[targetId]||{};

export const AFFORDANCE_WEIGHTS=Object.freeze({
  strategy:.55,curiosity:.45,social:.4,relationship:.3,inventoryFit:.35,
  knowledgeGap:.5,novelty:.4,effort:-.25,risk:-.3,cooldown:-.8,outcome:.35,
});

function proposal(family,concepts,actions){
  return {source:'local',affordanceFamily:family,concepts:[...new Set(concepts.filter(Boolean))],actions};
}

function resourceAction(citizen,deposit,type,duration,purpose,payload={}){
  const concept=resourceConceptId(deposit),distance=dist(citizen.position,deposit.position);
  const terminal={type,durationMinutes:duration,targetId:deposit.id,purpose,concepts:[concept],payload};
  return distance>1
    ?[{type:'MOVE',durationMinutes:Math.max(2,Math.ceil(distance*2)),targetId:deposit.id,targetPosition:deposit.position,purpose,concepts:[concept]},terminal]
    :[terminal];
}

function knowledgeForEntity(citizen,entityId){
  return storedKnowledgeForEntity(citizen,entityId);
}

function attentionWindow(values,limit,citizen,at){
  if(values.length<=limit)return values;
  const start=(hash32(citizen.id)+Math.floor(at/120)*limit)%values.length;
  return Array.from({length:limit},(_,i)=>values[(start+i)%values.length]);
}

function hasUnknownObservableProperty(citizen,target){
  const properties=target.properties||MATERIAL_PROPERTIES[target.material||target.type]||{};
  return Object.keys(properties).some(property=>!knows(citizen,stableId('kprop',target.id,property)));
}

// Capture one local view per search. Every candidate sees the same memories
// and resource positions until the resident commits a decision.
function spatialContext(world,citizen,at){
  const people=Object.values(citizen.spatialMemory?.entities||{}).filter(entry=>
    entry.kind==='citizen'&&Number(at)-Number(entry.worldMinute||0)<=1440);
  const deposits=(world.resourceDeposits||[]).filter(d=>d.quantity>0&&knowsEntity(citizen,d.id));
  return {
    deposits,
    resourceNear:point=>deposits.some(d=>dist(d.position,point)<=12),
    crowdNear(point,radius){
      let count=0;
      for(const entry of people)if(entry.position&&dist(entry.position,point)<=radius)count++;
      return count;
    },
  };
}

export function explorationTarget(world,citizen,at=world.clock.worldMinute){
  const journey=chosenJourney(citizen);
  if(journey)return {x:journey.x,y:journey.y};
  const map=citizen.explorationMap||{},cycle=Math.floor(Number(at||0)/90),candidates=[];
  const spatial=spatialContext(world,citizen,at);
  for(let cy=0;cy<10;cy++)for(let cx=0;cx<10;cx++){
    const target={x:5+cx*10,y:5+cy*10},key=`${cx}:${cy}`;
    const visits=Number(map[key]?.visits||0),distance=dist(citizen.position,target);
    const crowd=spatial.crowdNear(target,10);
    const knownResource=spatial.resourceNear(target);
    const deterministic=(hash32(`${world.seed}|${citizen.id}|${cycle}|frontier|${key}`)%10000)/10000;
    const score=
      (1/(1+visits))*2.4+
      Math.min(1,distance/70)*.62+
      (1-Math.min(1,crowd/14))*1.05+
      (knownResource?.55:0)+
      deterministic*.7;
    candidates.push({target,key,score});
  }
  candidates.sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
  const picked=candidates[0]?.target||{x:50,y:50};
  return nearestDryLandPoint(world,picked,8,{sleepSafe:false});
}

function localCrowding(world,position,radius=12){
  return (world.citizens||[]).filter(other=>other.alive&&dist(other.position,position)<=radius).length;
}

function exploreCandidate(world,citizen,at){
  const target=explorationTarget(world,citizen,at),distance=dist(citizen.position,target);
  const localCrowd=Math.max(0,localCrowding(world,citizen.position,12)-1);

  const immediateKnownResource=(world.resourceDeposits||[]).some(deposit=>
    deposit.quantity>0 &&
    knowsEntity(citizen,deposit.id) &&
    knows(citizen,resourceConceptId(deposit)) &&
    dist(citizen.position,deposit.position)<=3
  );

  // Population density is a real local pressure. Useful resources underfoot
  // still win, but after a local routine completes the crowded center should
  // no longer dominate every decision indefinitely.
  const crowdPressure=immediateKnownResource
    ? Math.min(.18,Math.max(0,localCrowd-10)*.012)
    : Math.min(.55,Math.max(0,localCrowd-12)*.024);

  const opportunityPenalty=immediateKnownResource?.22:0;
  const visits=Number(citizen.explorationMap?.[explorationCellKey(target)]?.visits||0);
  const frontierGap=visits===0?.15:Math.max(.05,.15/(1+visits));

  return {
    family:'explore',
    key:`explore:${Math.floor(target.x)}:${Math.floor(target.y)}`,
    utility:Math.max(.03,.08+crowdPressure-opportunityPenalty-nightPressure(world)*.06),
    knowledgeGap:frontierGap,
    novelty:visits===0?.84:.52,
    effort:Math.min(1,distance/70),
    risk:.14+nightPressure(world)*.18,
    proposal:proposal('explore',[],[
      {
        type:'MOVE',
        durationMinutes:Math.max(6,Math.ceil(distance*2)),
        targetPosition:target,
        purpose:'explore',
        concepts:[]
      },
      {
        type:'OBSERVE',
        durationMinutes:12,
        purpose:'explore',
        concepts:[]
      },
    ])
  };
}
function terrainBlocksSleep(world,site){
  const kind=terrainAt(world,site.x,site.y).kind;
  return isSleepUnsafeTerrainKind(kind);
}

function buildTerrainConflict(world,site,footprintRadius=2.7,clearance=.55){
  const radius=Math.max(.5,Number(footprintRadius)||2.7)+Math.max(0,Number(clearance)||0);
  if(isWaterTerrainKind(terrainAt(world,site.x,site.y).kind))return true;
  for(const fraction of [.25,.5,.75,1]){
    const r=radius*fraction;
    for(let step=0;step<24;step++){
      const angle=step/24*Math.PI*2;
      if(terrainAt(world,site.x+Math.cos(angle)*r,site.y+Math.sin(angle)*r).kind==='river')return true;
    }
  }
  return false;
}

function buildSiteConflict(world,site,footprintRadius=2.7,buffer=1.9){
  const collides=(world.buildings||[]).some(building=>
    building?.position &&
    Math.hypot(site.x-building.position.x,site.y-building.position.y) <
      footprintRadius + Math.max(2.25,Number(building.footprintRadius)||2.25) + buffer
  ) || (world.projects||[]).some(project=>
    project?.status==='construction' &&
    project?.site &&
    Math.hypot(site.x-project.site.x,site.y-project.site.y) <
      footprintRadius + Math.max(2.15,Number(project.footprintRadius)||2.15) + buffer
  );
  return collides;
}

export function proposeBuildSite(world,citizen,at=world.clock.worldMinute){
  const footprintRadius=2.7,map=citizen.explorationMap||{},anchors=[{...citizen.position}];

  for(const [key,entry] of Object.entries(map)){
    if(Number(entry?.visits||0)<=0)continue;
    const [cx,cy]=key.split(':').map(Number);
    if(Number.isFinite(cx)&&Number.isFinite(cy))anchors.push({x:5+cx*10,y:5+cy*10});
  }
  const spatial=spatialContext(world,citizen,at);
  for(const deposit of spatial.deposits)anchors.push({...deposit.position});

  const seen=new Set(),unique=[];
  for(const anchor of anchors){
    const key=`${Math.round(anchor.x)}:${Math.round(anchor.y)}`;
    if(!seen.has(key)){seen.add(key);unique.push(anchor);}
  }

  const candidates=[];
  const attended=[unique[0],...attentionWindow(unique.slice(1),11,citizen,at)];
  for(let ai=0;ai<attended.length;ai++){
    const anchor=attended[ai];
    for(const radius of [4,7,10])for(let step=0;step<12;step++){
      const h=hash32(`${world.seed}|${citizen.id}|${Math.floor(at/120)}|build-site|${ai}|${radius}|${step}`);
      const angle=((h%10000)/10000)*Math.PI*2;
      const site={
        x:Math.max(4,Math.min(96,anchor.x+Math.cos(angle)*radius)),
        y:Math.max(4,Math.min(96,anchor.y+Math.sin(angle)*radius))
      };
      if(buildSiteConflict(world,site,footprintRadius))continue;

      const crowd=spatial.crowdNear(site,11);
      const buildings=(world.buildings||[]).filter(b=>b.position&&dist(b.position,site)<=14).length;
      const projects=(world.projects||[]).filter(pr=>pr.status==='construction'&&pr.site&&dist(pr.site,site)<=14).length;
      const visited=Number(map[explorationCellKey(site)]?.visits||0)>0?1:0;
      const knownResource=spatial.resourceNear(site)?1:0;
      const travel=Math.min(1,dist(citizen.position,site)/70);
      const score=
        visited*.45+
        knownResource*.38+
        ((h%997)/997)*.12-
        Math.min(1,crowd/12)*1.05-
        Math.min(1,(buildings+projects)/5)*1.1-
        travel*.38;
      candidates.push({site,score});
    }
  }

  candidates.sort((a,b)=>b.score-a.score||a.site.x-b.site.x||a.site.y-b.site.y);
  // Checking the footprint before scoring costs 97 terrain samples per
  // candidate. The first valid site in the same total order wins either way.
  for(const {site} of candidates)if(!buildTerrainConflict(world,site,footprintRadius))return site;
  return null;
}

export function constructionOpportunity(world,citizen,at=world.clock.worldMinute,
  inventory=attentionWindow(heldObjects(world,citizen),12,citizen,at),facts=null){
  if(inventory.length<2)return null;
  const heldFacts=facts??new Map(inventory.map(object=>[object.id,knowledgeForEntity(citizen,object.id)]));
  const testedHeld=inventory.filter(object=>heldFacts.get(object.id).length);
  if(testedHeld.length>=2&&!world.projects.some(project=>project.status==='construction'&&project.initiatorId===citizen.id)){
    // Demand is evaluated where the Citizen currently lives/experiences the
    // problem, BEFORE looking for empty land. Empty land is not itself demand.
    const demand=constructionDemand(world,citizen,citizen.position,at);
    const inputObjectIds=testedHeld.map(object=>object.id);
    const initiative=!demand.shouldBuild&&prototypeEvidence(world,citizen,inputObjectIds);
    if(demand.shouldBuild||initiative){
      const conceptsForBuild=[...new Set(testedHeld.flatMap(object=>heldFacts.get(object.id).map(entry=>entry.concept)))].slice(0,12);
      const site=proposeBuildSite(world,citizen,at);
      if(site)return {
        family:'build',
        key:`build:new:${Math.floor(site.x)}:${Math.floor(site.y)}`,
        utility:initiative?.34+.18*clamp01(citizen.psychology?.confidence)+.18*clamp01(citizen.psychology?.curiosity):.06+demand.score*.52,
        inventoryFit:1,
        knowledgeGap:.06,
        novelty:.10,
        effort:.34,
        risk:.18,
        proposal:proposal('build',conceptsForBuild,[
          ...(dist(citizen.position,site)>1.2?[{
            type:'MOVE',
            durationMinutes:Math.max(4,Math.ceil(dist(citizen.position,site)*2)),
            targetPosition:site,
            purpose:'construct',
            concepts:conceptsForBuild
          }]:[]),
          {
            type:'BUILD',
            durationMinutes:15,
            purpose:'construct',
            concepts:conceptsForBuild,
            payload:{
              inputObjectIds,
              site,
              workMinutes:240,
              form:initiative?'platform':'structure',
              reasonSummary:initiative?'citizen_material_trial':'observed_unsheltered_need',
              reasonConceptIds:conceptsForBuild,
              ...(initiative?{initiative:'material_trial'}:{demandEvidence:demand.evidence})
            }
          }
        ])
      };
    }
  }

  return null;
}

export function enumerateAffordances(world,citizen,at=world.clock.worldMinute,inventory){
  if(!citizen?.alive||citizen.currentActionId)return [];
  const candidates=[],held=inventory??heldObjects(world,citizen);
  const heldAttention=attentionWindow(held,12,citizen,at);
  const heldFacts=new Map(heldAttention.map(object=>[object.id,knowledgeForEntity(citizen,object.id)]));
  const materialStock=new Map();
  for(const object of held)materialStock.set(object.material,(materialStock.get(object.material)||0)+object.quantity);
  const knownResources=world.resourceDeposits.filter(deposit=>deposit.quantity>0&&knowsEntity(citizen,deposit.id)&&knows(citizen,resourceConceptId(deposit)));
  // Match the cognitive context's 12 people / 32 concepts attention window.
  // Rotating it avoids a lifetime all-concepts × all-neighbors comparison when
  // mature citizens return to affordance deliberation after learned practice.
  const nearby=attentionWindow(world.citizens.filter(other=>other.id!==citizen.id&&other.alive&&knowsEntity(citizen,other.id)&&dist(citizen.position,other.position)<=10),12,citizen,at);

  // Remembered skills are opportunities, not an unconditional decision. A
  // full memory must still compete with exploration, needs and ongoing work.
  // Use the same activity family as a fresh experiment/demonstration so that
  // switching procedure IDs cannot bypass outcome learning and cooldowns.
  const remembered=procedureProposal(world,citizen,at);
  if(remembered){
    const action=remembered.actions[0],teaching=action.type==='TEACH',family=teaching?'teach':'experiment';
    const confidence=clamp01(citizen.procedureKnowledge?.find(entry=>entry.procedureId===action.payload.procedureId)?.confidence);
    candidates.push({
      family,key:`${family}:procedure:${action.payload.procedureId}`,targetId:action.targetId,
      // Confidence gives proven practice a value distinct from novelty. It
      // can win for a cautious mind without becoming unconditional priority.
      utility:teaching?.16:.24+.7*confidence,social:teaching?.8:0,
      inventoryFit:teaching?0:.65,knowledgeGap:teaching?.65:0,
      novelty:teaching?.25:0,effort:teaching?.08:.12,risk:teaching?clamp01(relation(citizen,action.targetId).fear):.12,
      proposal:{...remembered,affordanceFamily:family},
    });
  }

  for(const deposit of knownResources){
    const distance=dist(citizen.position,deposit.position),heldSame=materialStock.get(deposit.type)||0;
    candidates.push({family:'gather',key:`gather:${deposit.id}`,targetId:deposit.id,utility:.32,inventoryFit:clamp01(1-heldSame/2),novelty:heldSame?0:.25,effort:Math.min(1,distance/50),risk:clamp01(deposit.accessDifficulty),proposal:proposal('gather',[resourceConceptId(deposit)],resourceAction(citizen,deposit,'GATHER',12,'self_directed',{quantity:1}))});
    if(!held.length&&hasUnknownObservableProperty(citizen,deposit))candidates.push({family:'experiment',key:`experiment:${deposit.id}:observe`,targetId:deposit.id,utility:.08,knowledgeGap:.55,novelty:.55,effort:Math.min(1,distance/50),risk:clamp01(deposit.accessDifficulty),proposal:proposal('experiment',[resourceConceptId(deposit)],[{type:'EXPERIMENT',durationMinutes:30,targetId:deposit.id,purpose:'experiment',concepts:[resourceConceptId(deposit)],payload:{targetIds:[deposit.id],methodCode:'observe'}}])});
  }

  for(const [index,object] of heldAttention.entries()){
    const facts=heldFacts.get(object.id);
    // These are motor hypotheses over personally observed matter, not recipes or
    // named technologies. The physical interpreter may reject any attempt.
    if(facts.length&&index<4){
      const cycle=hash32(`${citizen.id}|${object.id}|${Math.floor(at/180)}`)%4;
      const hypotheses=[{primitive:'rotate',target:0,angle:45,workJ:30},{primitive:'impact',target:0,forceN:120,workJ:150},{primitive:'abrade',target:0,workJ:150},{primitive:'shape',target:0,form:'hollow',workJ:200}];
      candidates.push({family:'experiment',key:`physical:${object.id}:${cycle}`,targetId:object.id,utility:.24,inventoryFit:.65,knowledgeGap:.5,novelty:.6,effort:.12,risk:.12,proposal:proposal('experiment',[],[{type:'EXPERIMENT',durationMinutes:20,targetId:object.id,purpose:'experiment',concepts:[],payload:{inputObjectIds:[object.id],operations:[hypotheses[cycle]]}}])});
    }
    if(hasUnknownObservableProperty(citizen,object))candidates.push({family:'experiment',key:`experiment:${object.id}:observe`,targetId:object.id,utility:.48,knowledgeGap:1,inventoryFit:.8,novelty:.85,effort:.05,risk:.05,proposal:proposal('experiment',[],[{type:'EXPERIMENT',durationMinutes:30,targetId:object.id,purpose:'experiment',concepts:[],payload:{targetIds:[object.id],methodCode:'observe'}}])});
    if(object.kind!=='bundle'&&facts.length)candidates.push({family:'transform',key:`transform:${object.id}`,targetId:object.id,utility:.24,inventoryFit:.9,knowledgeGap:.2,novelty:.55,effort:.2,risk:.12,proposal:proposal('transform',facts.map(entry=>entry.concept),[{type:'ASSEMBLE',durationMinutes:35,purpose:'experiment',concepts:facts.map(entry=>entry.concept),payload:{inputObjectIds:[object.id],quantities:[object.quantity],form:'bundle'}}])});
  }

  const concepts=nearby.length?attendedConcepts(citizen,hash32(citizen.id)+Math.floor(at/120)*32,32):[];
  for(const other of nearby){
    const gap=concepts.find(concept=>!knows(other,concept));
    if(gap){
      const rel=relation(citizen,other.id);
      candidates.push({family:'communicate',key:`communicate:${other.id}:${gap}`,targetId:other.id,utility:.18,social:1,relationship:clamp01((Number(rel.familiarity)||0)+(Number(rel.trust)||0))/2,knowledgeGap:.75,novelty:.5,effort:.05,risk:clamp01(rel.fear),proposal:proposal('communicate',[gap],[{type:'COMMUNICATE',durationMinutes:5,targetId:other.id,purpose:'communicate',concepts:[gap],payload:{concept:gap}}])});
      if(Number(rel.trust||0)>=.55)candidates.push({family:'teach',key:`teach:${other.id}:${gap}`,targetId:other.id,utility:.16,social:.8,relationship:clamp01(rel.trust),knowledgeGap:.65,novelty:.25,effort:.08,risk:clamp01(rel.fear),proposal:proposal('teach',[gap],[{type:'TEACH',durationMinutes:10,targetId:other.id,purpose:'communicate',concepts:[gap],payload:{concept:gap}}])});
    }
    const need=Math.max(clamp01((55-other.body.hydration)/55),clamp01((55-other.body.calories)/55),clamp01((75-other.body.health)/75));
    if(need>0)candidates.push({family:'care',key:`care:${other.id}`,targetId:other.id,utility:.16+need*.3,social:.8,relationship:clamp01(Number(relation(citizen,other.id).affection)||0),knowledgeGap:0,novelty:.15,effort:.05,risk:0,proposal:proposal('care',[],[{type:'CARE',durationMinutes:10,targetId:other.id,purpose:'care',concepts:[]}])});
    const gift=held[0],trust=Number(relation(citizen,other.id).trust)||0;
    if(gift&&trust>=.3)candidates.push({family:'transfer',key:`transfer:${other.id}:${gift.id}`,targetId:other.id,utility:.12,social:.7,relationship:clamp01(trust),inventoryFit:clamp01(gift.quantity/4),novelty:.2,effort:.05,risk:0,proposal:proposal('transfer',[],[{type:'TRANSFER',durationMinutes:5,targetId:other.id,purpose:'cooperate',concepts:[],payload:{objectId:gift.id}}])});
  }


  let looseCount=0;
  for(const object of holderCandidates(world,null)){
    if(!(object.quantity>0&&object.holderId==null&&object.position&&dist(citizen.position,object.position)<=14&&knowsEntity(citizen,object.id)))continue;
    if(++looseCount>6)break;
    const distance=dist(citizen.position,object.position);
    candidates.push({family:'pickup',key:`pickup:${object.id}`,targetId:object.id,utility:.10,inventoryFit:.35,novelty:object.provenance?.type==='DESTRUCTION_SALVAGE'?.42:.12,effort:Math.min(.35,distance/40),risk:.03,proposal:proposal('pickup',[],distance>1.5?[{type:'MOVE',durationMinutes:Math.max(2,Math.ceil(distance*2)),targetId:object.id,targetPosition:object.position,purpose:'self_directed',concepts:[]},{type:'PICKUP',durationMinutes:5,targetId:object.id,purpose:'self_directed',concepts:[]}]:[{type:'PICKUP',durationMinutes:5,targetId:object.id,purpose:'self_directed',concepts:[]}])});
  }

  const repairMaterial=held.find(object=>object.quantity>.1);
  const structures=(world.buildings||[]).filter(b=>b.position&&b.condition>0&&knowsEntity(citizen,b.id));
  structures.sort((a,b)=>dist(citizen.position,a.position)-dist(citizen.position,b.position));
  for(const structure of structures.slice(0,5)){
    const distance=dist(citizen.position,structure.position),use=structureUseSummary(world,structure.id,at);
    const effort=Math.min(.55,distance/50);
    const steward=structure.provenance?.initiatorId;
    const own=steward===citizen.id;
    const attachment=clamp01(use.minutes/5000);
    const risk=own?.08:.22+attachment*.35;
    const nearbyAction=(type,durationMinutes,payload={})=>[
      ...(distance>1.5?[{type:'MOVE',durationMinutes:Math.max(2,Math.ceil(distance*2)),
        targetId:structure.id,targetPosition:structure.position,purpose:'self_directed',concepts:[]}]:[]),
      {type,durationMinutes,targetId:structure.id,purpose:'self_directed',concepts:[],payload}
    ];
    if(repairMaterial&&structure.condition<.82)candidates.push({family:'repair',key:`repair:${structure.id}`,
      targetId:structure.id,utility:.12+(1-structure.condition)*.3+attachment*.2,inventoryFit:.55,novelty:.12,
      effort,risk:.04,proposal:proposal('repair',[],nearbyAction('REPAIR',30,{materialObjectId:repairMaterial.id,effortMinutes:30}))});
    const salvage=clamp01((1-structure.condition)*.6+(own?.3:.12)-attachment*.6);
    candidates.push({family:'dismantle',key:`dismantle:${structure.id}`,targetId:structure.id,
      utility:.04+salvage*.48,inventoryFit:salvage*.65,novelty:.14,effort,risk,
      proposal:proposal('dismantle',[],nearbyAction('DISMANTLE',45,{effortMinutes:45}))});
    const associated=[steward,...(structure.provenance?.contributorIds||[])].filter(Boolean);
    const dispute=Math.max(0,...associated.map(id=>grievancePressure(world,citizen,id,at)));
    const assertiveness=clamp01(citizen.psychology?.aggression)*clamp01(citizen.psychology?.riskTolerance);
    candidates.push({family:'destroy',key:`destroy:${structure.id}`,targetId:structure.id,
      utility:.02+dispute*.52+assertiveness*.18,novelty:.08,effort,risk:risk+.12,
      proposal:proposal('destroy',[],nearbyAction('DESTROY',55,{effortMinutes:55}))});
  }

  const grievance=strongestGrievance(world,citizen,at);
  if(grievance&&grievance.severity>.28){
    const other=(world.citizens||[]).find(x=>x.id===grievance.againstId&&x.alive&&knowsEntity(citizen,x.id));
    if(other&&dist(citizen.position,other.position)<=10)candidates.push({family:'conflict',key:`attack:${other.id}`,targetId:other.id,utility:.02+grievance.severity*.34+clamp01(citizen.psychology.aggression)*.15,relationship:0,novelty:.02,effort:.08,risk:.65,proposal:proposal('conflict',[],[{type:'ATTACK',durationMinutes:6,targetId:other.id,purpose:'defend',concepts:[]}])});
  }

  if(Number(citizen.psychology.stress||0)>.45&&Number(citizen.psychology.aggression||0)>.42){
    for(const deposit of knownResources.filter(d=>d.type!=='water').slice(0,2)){
      const distance=dist(citizen.position,deposit.position);
      candidates.push({family:'destroy',key:`destroy-resource:${deposit.id}`,targetId:deposit.id,utility:.015+Number(citizen.psychology.aggression||0)*.08,novelty:.08,effort:Math.min(.5,distance/50),risk:.22,proposal:proposal('destroy',[resourceConceptId(deposit)],distance>1.5?[{type:'MOVE',durationMinutes:Math.max(2,Math.ceil(distance*2)),targetId:deposit.id,targetPosition:deposit.position,purpose:'self_directed',concepts:[resourceConceptId(deposit)]},{type:'DESTROY',durationMinutes:30,targetId:deposit.id,purpose:'self_directed',concepts:[resourceConceptId(deposit)],payload:{effortMinutes:30}}]:[{type:'DESTROY',durationMinutes:30,targetId:deposit.id,purpose:'self_directed',concepts:[resourceConceptId(deposit)],payload:{effortMinutes:30}}])});
    }
  }

  const activeProjects=(world.projects||[]).filter(project=>project.status==='construction'&&(project.initiatorId===citizen.id||knowsEntity(citizen,project.id)));
  for(const project of activeProjects){
    const distance=dist(citizen.position,project.site),conceptsForProject=(world.designs.find(design=>design.id===project.designId)?.concepts||[]).filter(concept=>knows(citizen,concept));
    if(!conceptsForProject.length)continue;
    const remaining=Math.max(0,project.workRequiredMinutes-project.workDoneMinutes);
    const workChunk=Math.min(45,Math.max(15,remaining));
    const action={type:'BUILD',durationMinutes:workChunk,targetId:project.id,purpose:'construct',concepts:conceptsForProject,payload:{projectId:project.id,workMinutes:workChunk}};
    const progress=project.workRequiredMinutes>0
      ? clamp01(project.workDoneMinutes/project.workRequiredMinutes)
      : 0;
    const continuityBoost=.38+.22*progress;

    candidates.push({
      family:project.initiatorId===citizen.id?'build':'cooperate',
      key:`build:${project.id}`,
      targetId:project.id,
      utility:.52+continuityBoost,
      relationship:project.initiatorId===citizen.id
        ? 0
        : clamp01(relation(citizen,project.initiatorId).trust),
      inventoryFit:1,
      novelty:.08,
      effort:Math.min(.55,distance/70),
      risk:.06,
      proposal:proposal(
        project.initiatorId===citizen.id?'build':'cooperate',
        conceptsForProject,
        distance>1
          ?[
            {
              type:'MOVE',
              durationMinutes:Math.max(2,Math.ceil(distance*2)),
              targetId:project.id,
              targetPosition:project.site,
              purpose:'cooperate',
              concepts:conceptsForProject
            },
            action
          ]
          :[action]
      )
    });
  }

  const construction=constructionOpportunity(world,citizen,at,heldAttention,heldFacts);
  if(construction)candidates.push(construction);

  candidates.push(exploreCandidate(world,citizen,at));
  candidates.push({family:'rest',key:'rest',utility:.04+clamp01(citizen.body.sleepPressure/100)*.35+nightPressure(world)*.1,novelty:0,effort:0,risk:0,proposal:proposal('rest',[],[{type:'REST',durationMinutes:20,purpose:'self_directed',concepts:[]}])});
  return candidates;
}

function scoringContext(world,citizen,at){
  const state=ensureCognitionState(citizen,at);
  const persistent=activeStrategy(citizen,at,world);
  const legacy=citizen.activeGoal?.kind==='strategy-v1'||citizen.activeGoal?.source==='personal-procedure'?null:citizen.activeGoal;
  const desired=new Set(persistent?.actionBias||legacy?.actionTypes||[]);
  const focus=citizen.cognition.life?.focusAction;
  if(focus)desired.add(focus);
  return {state,persistent,desired,journey:chosenJourney(citizen),activation:neuralScratch()};
}

function scoreCandidate(citizen,candidate,at,{state,persistent,desired,journey,activation}){
  const psychology=citizen.psychology||{},rel=relation(citizen,candidate.targetId);
  const actions=candidate.proposal.actions||[];
  const actionAligned=actions.some(action=>desired.has(action.type));
  const partnerAligned=Boolean(persistent?.partnerIds?.includes(candidate.targetId));
  const conceptAligned=Boolean(persistent?.focus&&(candidate.proposal.concepts||[]).includes(persistent.focus));
  const intentFamilies={explore:['explore'],understand:['experiment','transform'],share:['communicate','teach','transfer'],cooperate:['cooperate','transfer','communicate','build'],care:['care'],construct:['build','gather','transform','workshop'],adapt:['explore','experiment','transform']};
  const intentAligned=Boolean(persistent&&intentFamilies[persistent.intent]?.includes(candidate.family));
  const pursuing=journey&&candidate.family==='explore';
  const strategy=actionAligned||partnerAligned||conceptAligned||intentAligned||pursuing?1:0;
  const candidateCooldown=Number(state.cooldowns?.[candidate.key]?.untilWorldMinute||0)>at;
  const familyCooldown=Number(state.cooldowns?.[`family:${candidate.family}`]?.untilWorldMinute||0)>at;
  const cooldown=candidateCooldown||familyCooldown?1:0;
  const relationValue=Math.max(clamp01(candidate.relationship),clamp01((Number(rel.trust)||0)+(Number(rel.familiarity)||0))/2);
  neuralActivations(citizen,candidate,strategy,relationValue,activation);
  return Number(candidate.utility||0)
    +rememberedPreference(citizen,actions,candidate.targetId,at)
    +developmentBias(citizen,actions.at(-1),at)
    +neuralPreference(citizen.cognition.brain,activation)
    +AFFORDANCE_WEIGHTS.strategy*strategy
    +AFFORDANCE_WEIGHTS.curiosity*clamp01(psychology.curiosity)*clamp01(candidate.knowledgeGap||candidate.novelty)
    +AFFORDANCE_WEIGHTS.social*clamp01(psychology.socialDrive)*clamp01(candidate.social)
    +AFFORDANCE_WEIGHTS.relationship*relationValue
    +AFFORDANCE_WEIGHTS.inventoryFit*clamp01(candidate.inventoryFit)
    +AFFORDANCE_WEIGHTS.knowledgeGap*clamp01(candidate.knowledgeGap)
    +AFFORDANCE_WEIGHTS.novelty*clamp01(psychology.noveltySeeking)*clamp01(candidate.novelty)
    +AFFORDANCE_WEIGHTS.effort*clamp01(candidate.effort)
    +AFFORDANCE_WEIGHTS.risk*clamp01(candidate.risk)*(1-clamp01(psychology.riskTolerance))
    +AFFORDANCE_WEIGHTS.cooldown*cooldown
    +AFFORDANCE_WEIGHTS.outcome*outcomeModifier(citizen,candidate.family,at);
}

export function scoreAffordance(world,citizen,candidate,at=world.clock.worldMinute){
  return scoreCandidate(citizen,candidate,at,scoringContext(world,citizen,at));
}

function stableCandidateOrder(world,citizen,a,b,at){
  const left=hash32(`${world.seed}|${citizen.id}|${Math.floor(at/10)}|${a.key}`),right=hash32(`${world.seed}|${citizen.id}|${Math.floor(at/10)}|${b.key}`);
  return left-right||a.key.localeCompare(b.key);
}

export function chooseAffordance(world,citizen,at=world.clock.worldMinute,{includeProgram=false,accept=null}={}){
  if(!citizen?.alive||citizen.currentActionId)return null;
  const inventory=heldObjects(world,citizen);
  const candidates=enumerateAffordances(world,citizen,at,inventory);
  if(!candidates.length)return null;
  // The program selector and local planner refer to the same current site.
  const construction=candidates.find(c=>c.family==='build'&&c.key.startsWith('build:new:'));
  const currentConstruction=()=>construction;
  const device=includeProgram?workshopProgram(world,citizen,at,currentConstruction,inventory):null;
  if(device){
    const action=device.actions.at(-1),utility=action.type==='REST'?.14:.43;
    candidates.push({family:'program-run',key:`device:${device.programId}`,targetId:action.targetId,
      utility:utility+device.reuseValue,effort:clamp01(device.actions.reduce((sum,item)=>sum+item.durationMinutes,0)/180),
      proposal:device});
  }
  const invention=includeProgram?workshopOpportunity(world,citizen,at,inventory):null;
  if(invention){
    candidates.push({family:'workshop',key:'workshop:invent',utility:.44+clamp01(citizen.psychology?.confidence)*.2,
      effort:.13,novelty:.7,knowledgeGap:.5,proposal:proposal('workshop',[],[
        {type:'WORKSHOP',durationMinutes:30,purpose:'construct',payload:invention}
      ])});
  }
  const routines=includeProgram?availablePrograms(world,citizen,at,hash32(`${citizen.id}|${at}`),currentConstruction):[];
  let considered=0;
  for(const routine of routines){
    const action=routine.actions.find(item=>item.type!=='MOVE'),utilities={CARE:.34,REST:.1,OBSERVE:.08};
    candidates.push({family:'program-run',key:`program:${routine.programId}`,targetId:action.targetId,
      utility:(utilities[action.type]??.36)+routine.reuseValue,effort:clamp01(routine.actions.reduce((sum,item)=>sum+item.durationMinutes,0)/180),
      social:['CARE','COMMUNICATE','TRANSFER'].includes(action.type)?1:0,proposal:routine});
    if(++considered===3)break;
  }
  const source=includeProgram?programAuthorshipSource(world,citizen):null;
  if(source){
    const experience=Number(citizen.cognition?.local?.outcomes?.[source.affordanceFamily]?.successes||0);
    candidates.push({family:'program',key:`program:author:${source.affordanceFamily}`,
      utility:.4+clamp01(citizen.psychology?.confidence)*.25+Math.min(.25,experience/16),effort:.09,novelty:.55,knowledgeGap:.36,
      proposal:proposal('program',[],[{type:'PROGRAM',durationMinutes:20,purpose:'self_directed',
        payload:{sourcePlanId:source.id}}])});
  }
  const context=scoringContext(world,citizen,at);
  for(const candidate of candidates)candidate.score=scoreCandidate(citizen,candidate,at,context);
  candidates.sort((a,b)=>b.score-a.score||stableCandidateOrder(world,citizen,a,b,at));
  const selected=accept?candidates.find(candidate=>accept(candidate.proposal)):candidates[0];
  if(!selected)return null;
  scoreCandidate(citizen,selected,at,context);
  context.state.lastLocalChoiceMinute=at;
  return {...selected.proposal,neuralActivation:Array.from(context.activation)};
}
