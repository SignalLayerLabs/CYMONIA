// The lived controller has no access to the evaluator, treatment or hidden laws.
const unit=x=>Math.max(0,Math.min(1,x));
const round=x=>Math.round(x*10000)/10000;
const social=new Set(['COMMUNICATE','TEACH','CARE','TRANSFER','PROMISE']);
const state=c=>c?.cognition?.development;
const relief=c=>c.body.health+c.body.hydration+c.body.calories-c.body.sleepPressure;

export function enableDevelopment(world){
  for(const c of world.citizens){
    if(!c.alive||state(c))continue;
    c.cognition.development={version:1,since:world.clock.worldMinute,identity:c.id,
      model:{},episodes:[],affect:0,surprise:0,experience:0,brier:0,goal:null};
  }
}

// Retrieve by action and reconstruct from personal traces and the consolidated
// prior. A weak trace can yield a biased estimate. Never overwrite evidence.
export function reconstruct(c,type,at){
  const brain=state(c),episode=brain?.episodes.findLast(e=>e.type===type);
  if(!episode)return null;
  const confidence=1/(1+Math.max(0,at-episode.minute)/1440);
  const mean=brain.model[type]?.value??0;
  return {source:'reconstruction',from:episode.actionId,confidence,
    estimate:confidence*episode.actual+(1-confidence)*mean};
}

export function developmentBias(c,action,at){
  const brain=state(c);
  if(!brain||!action)return 0;
  const knowledge=brain.model[action.type];
  const uncertainty=1/Math.sqrt(1+(knowledge?.count||0));
  const recall=at==null?null:reconstruct(c,action.type,at);
  const interest=brain.goal?.type===action.type ? .05 : 0;
  const explore=(c.psychology.curiosity+brain.affect*.2)*uncertainty;
  return .24*(knowledge?.value||0)+.07*(recall?.estimate||0)+.08*explore+
    interest-.1*(knowledge?.risk||0)*(1-c.psychology.riskTolerance);
}

export function predictAction(world,c,action){
  const brain=state(c);
  if(!brain)return;
  const prior=brain.model[action.type],n=prior?.count||0;
  const {calories,hydration,sleepPressure}=c.body;
  const signals=[['food',1-calories/100],['water',1-hydration/100],['sleep',sleepPressure/100],
    ['uncertainty',c.psychology.curiosity/Math.sqrt(n+1)],['contact',c.psychology.socialDrive*(social.has(action.type)?1:.15)]];
  const [focus,strength]=signals.sort((a,b)=>b[1]-a[1])[0];
  const working={actionId:action.id,focus,strength:round(strength),type:action.type,target:action.targetId,
    expected:prior?.value||0,probability:round(((prior?.successes||0)+1)/(n+2)),
    context:[round(c.position.x),round(c.position.y),round(world.environment.temperatureC)],
    balance:relief(c),knowledge:c.knowledge.length,skill:c.skills?.[action.type.toLowerCase()]??0};
  brain.working=working;
  // A continuation can begin before the previous action is settled.
  action.forecast=working;
}

export function settleAction(c,action,resolved){
  const brain=state(c),prediction=action.forecast;
  if(!brain||!prediction)return;
  delete action.forecast;
  const {type,target,focus,expected,probability,context}=prediction;
  const minute=action.endsWorldMinute;
  const change=relief(c)-prediction.balance;
  const acquired=c.knowledge.length-prediction.knowledge;
  const practice=(c.skills?.[type.toLowerCase()]??0)-prediction.skill;
  const actual=resolved?round(Math.tanh(.15+change/30+Math.max(0,acquired)*.1+practice)):-1;
  const error=round(actual-expected);
  const entry=brain.model[type]??={count:0,successes:0,value:0,risk:0};
  const rate=Math.max(.08,1/(entry.count+2));
  entry.count++;
  if(resolved)entry.successes++;
  entry.value=round(entry.value+rate*error);
  entry.risk=round(entry.risk+rate*(Number(!resolved)-entry.risk));
  brain.experience++;
  brain.brier=round(brain.brier+(Number(resolved)-probability)**2);
  brain.surprise=round(.85*brain.surprise+.15*Math.abs(error));
  brain.affect=round(.9*brain.affect+.1*actual);
  const emotion=round(Math.abs(error)+Math.abs(actual));
  const episode={actionId:action.id,minute,type,target,focus,context,expected,actual,error,
    probability,resolved,emotion,acquired,source:'experience'};
  // Preserve changes and surprises in a bounded working set. The learned
  // posterior outlives individual episodes and continues to adapt.
  brain.episodes.push(episode);
  if(brain.episodes.length>8){
    let discard=0;
    const salience=e=>e.emotion/(1+(minute-e.minute)/720);
    for(let i=1;i<7;i++)if(salience(brain.episodes[i])<salience(brain.episodes[discard]))discard=i;
    brain.episodes.splice(discard,1);
  }
  if(brain.working?.actionId===action.id)
    delete brain.working;
  if(error<-.25&&brain.goal?.type===type)brain.goal=null;
  else if(actual>0&&(!brain.goal||actual>=brain.goal.value/(1+(minute-brain.goal.minute)/720)))
    brain.goal={type,target,minute,value:actual,focus};
  const p=c.psychology;
  p.confidence=round(unit((p.confidence??.5)+.01*error));
  p.curiosity=round(unit(p.curiosity+.004*(Math.abs(error)-brain.surprise)));
  if(social.has(type)&&target&&c.relationships?.[target]){
    const bond=c.relationships[target];
    bond.affection=round(unit((bond.affection||0)+.01*actual));
    p.socialDrive=round(unit(p.socialDrive+.003*error));
  }
}

export function developmentSummary(c){
  const d=state(c);
  if(!d)return;
  return {version:d.version,experience:d.experience,focus:d.working?.focus,goal:d.goal,
    surprise:d.surprise,affect:d.affect,meanBrier:d.experience?round(d.brier/d.experience):null};
}
