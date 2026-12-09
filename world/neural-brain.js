import {rng} from './rng.js';

const VERSION=1;
const SCALE=127;
const WIDTH=6;
const MAX_INFLUENCE=.24;
const unit=value=>Math.max(0,Math.min(1,Number(value)||0));
const signed=value=>Math.round(SCALE*Math.max(-1,Math.min(1,value)));

export function ensureNeuralBrain(citizen){
  const saved=citizen.cognition.brain;
  if(saved?.version===VERSION&&saved.weights?.length===WIDTH)return saved;
  const random=rng(`neural-brain:${citizen.id}`);
  return citizen.cognition.brain={version:VERSION,weights:Array.from({length:WIDTH},()=>Math.floor(random()*17)-8)};
}

// A fixed nonlinear hidden layer mixes local signals. The output synapses
// belong to the citizen and are trained only on that citizen's own results.
export function neuralActivations(citizen,candidate,strategy,relationship,target){
  const traits=citizen.psychology||{};
  const curiosity=unit(traits.curiosity),empathy=unit(traits.empathy);
  const effort=unit(candidate.effort),risk=unit(candidate.risk);
  target[0]=signed(.65*curiosity*unit(candidate.knowledgeGap)+.6*unit(candidate.novelty)-.35*effort);
  target[1]=signed(unit(candidate.social)*(.35*unit(traits.socialDrive)+.35*empathy+.55*relationship)-.35*risk);
  target[2]=signed(.8*unit(candidate.inventoryFit)+.35*strategy-.35*effort);
  target[3]=signed(.55*unit(candidate.utility)+.55*strategy-.45*risk*(1-unit(traits.riskTolerance)));
  target[4]=signed(.75*effort+.55*risk*(1-unit(traits.riskTolerance))-.35*unit(traits.confidence));
  target[5]=signed(candidate.family==='rest'?unit(citizen.body?.sleepPressure/70):-.3*unit(citizen.body?.sleepPressure/70));
  return target;
}

function prediction(brain,activation){
  let sum=0;
  for(let i=0;i<WIDTH;i++)sum+=brain.weights[i]*activation[i];
  return sum/(SCALE*SCALE);
}

export function neuralPreference(brain,activation){
  return MAX_INFLUENCE*Math.tanh(prediction(brain,activation));
}

export function settleNeuralDecision(citizen,plan,ok){
  const activation=plan?.neuralActivation;
  if(!activation)return;
  delete plan.neuralActivation;
  if(!Array.isArray(activation)||activation.length!==WIDTH||activation.some(value=>!Number.isInteger(value)||Math.abs(value)>SCALE))return;
  const brain=ensureNeuralBrain(citizen);
  const estimate=Math.tanh(prediction(brain,activation));
  const delta=.18*((ok?.65:-1)-estimate)*(1-estimate*estimate);
  for(let i=0;i<WIDTH;i++)brain.weights[i]=signed(brain.weights[i]/SCALE+delta*activation[i]/SCALE);
}

export function neuralScratch(){return new Int8Array(WIDTH);}
