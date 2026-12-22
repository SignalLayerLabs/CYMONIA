import {stableId} from './rng.js';
import {appendEvent} from './ledger.js';
import {learn,knowsEntity} from './epistemics.js';
import {updateRelationship} from './society.js';

const unit=x=>Math.min(1,Math.max(0,x));
const mind=c=>c.cognition.inquiry;
const recent=(list,item,n)=>{list.push(item);if(list.length>n)list.shift();};
const mean=values=>values.reduce((sum,n)=>sum+n,0)/values.length;

export function initInquiry(c){
  return c.cognition.inquiry??={readings:[],reports:[],sources:{},features:[0,1],revision:0,
    prediction:null,tool:null,errors:[],inheritedFrom:null};
}

// Fit on evidence only. A new basis changes how every subsequent observation
// is encoded, even with no deployed program. Small ridge handles repeated x.
function fit(data,features){
  const n=features.length;
  const rows=features.map((_,i)=>Array.from({length:n+1},(_,j)=>i===j?.0001:0));
  for(const {x,y,weight=1} of data){
    const vector=features.map(k=>x**k);
    for(let i=0;i<n;i++){
      const factor=weight*vector[i];
      for(let j=0;j<n;j++)rows[i][j]+=factor*vector[j];
      rows[i][n]+=factor*y;
    }
  }
  for(let i=0;i<n;i++){
    const pivot=rows[i][i];
    for(let j=i;j<=n;j++)rows[i][j]/=pivot;
    for(let k=0;k<n;k++)if(k!==i){
      const scale=rows[k][i];
      for(let j=i;j<=n;j++)rows[k][j]-=scale*rows[i][j];
    }
  }
  return {features,weights:rows.map(row=>row[n])};
}

export function evaluate(model,x){
  return unit(model.weights.reduce((sum,w,i)=>sum+w*x**model.features[i],0));
}

function evidence(q){
  return q.readings.concat(q.reports.filter(r=>r.status==='pending').map(r=>
    ({x:r.x,y:r.y,weight:q.sources[r.source].trust})));
}

export function refit(c,features){
  return fit(evidence(mind(c)),features);
}

export function estimate(c,x,recallOnly=false){
  const q=mind(c);
  if(!q?.readings.length)return .5;
  if(recallOnly){
    const nearest=q.readings.reduce((a,b)=>Math.abs(a.x-x)<Math.abs(b.x-x)?a:b);
    return nearest.y;
  }
  q.prediction??=fit(evidence(q),q.features);
  return evaluate(q.prediction,x);
}

export function observe(world,c,x,y,expected){
  const q=mind(c),minute=world.clock.worldMinute;
  const id=stableId('reading',c.id,minute,x,y);
  const reading={id,source:c.id,minute,x,y,expected,error:y-expected};
  const event=appendEvent(world,'INSTRUMENT_OBSERVED',c.id,reading);
  learn(c,id,{kind:'measurement',eventId:event.id},1,minute);
  for(const report of q.reports){
    if(report.status!=='pending'||report.x!==x)continue;
    const source=q.sources[report.source];
    const confirmed=Math.abs(y-report.y)<.01;
    source[confirmed?'confirmed':'rejected']++;
    source.trust=(source.confirmed+1)/(source.confirmed+source.rejected+2);
    report.status=confirmed?'replicated':'contradiction';
    report.checkedBy=id;
    updateRelationship(world,c,report.source,{trust:confirmed?.04:-.08},minute);
    appendEvent(world,'REPORT_CHECKED',c.id,{claim:report.id,reading:id,status:report.status},[event.id]);
  }
  recent(q.readings,reading,64);
  recent(q.errors,Math.abs(y-expected),8);
  q.prediction=null;
  return reading;
}

export function transmit(world,sender,receiver,reading){
  if(!sender?.alive||!receiver?.alive||sender.id===receiver.id||!mind(receiver)||!reading||
    !mind(sender)?.readings.includes(reading)||!knowsEntity(sender,receiver.id)||
    Math.hypot(sender.position.x-receiver.position.x,sender.position.y-receiver.position.y)>12)return false;
  const q=mind(receiver);
  if(q.reports.some(r=>r.id===reading.id))return false;
  const method=mind(sender).tool;
  const report={id:reading.id,source:sender.id,x:reading.x,y:reading.y,status:'pending',
    method:method?{id:method.id,features:[...method.features]}:null};
  const event=appendEvent(world,'MEASUREMENT_TAUGHT',sender.id,{receiverId:receiver.id,report:{...report}});
  q.sources[sender.id]??={confirmed:0,rejected:0,trust:.5};
  recent(q.reports,report,32);
  q.prediction=null;
  learn(receiver,report.id,{kind:'testimony',from:sender.id,eventId:event.id},q.sources[sender.id].trust,world.clock.worldMinute);
  return true;
}

// The learner chooses between trying an overlooked setting, reproducing
// testimony and controlling the outcome. It sees no hidden coefficient.
export function selectInput(c,options,recallOnly,predictions){
  const q=mind(c);
  if(!q?.readings.length)return options[0];
  const {curiosity,confidence,socialDrive}=c.psychology;
  const report=q.reports.find(r=>r.status==='pending');
  if(report&&q.readings.at(-1)?.x!==report.x&&
    socialDrive+curiosity+mean(q.errors)>1.3+q.sources[report.source].trust*.4)return report.x;
  const target=unit(.5+(.5-c.body.hydration/100)*.3+(c.cognition.development?.affect||0)*.2);
  let best=-Infinity,choice=options[0];
  for(const [i,x] of options.entries()){
    const novelty=Math.min(...q.readings.map(r=>Math.abs(r.x-x)));
    const guess=predictions?.[i]??estimate(c,x,recallOnly);
    const value=(curiosity+mean(q.errors))*novelty-(.1+confidence)*Math.abs(guess-target);
    if(value>best){best=value;choice=x;}
  }
  return choice;
}

// Generate and test a numerical program by composing the learner's own
// current monomials. The expression space grows with prior representations.
export function propose(c,recursive){
  const q=mind(c),data=q.readings;
  if(data.length<8)return null;
  const train=data.filter((_,i)=>i%4!==3),validation=data.filter((_,i)=>i%4===3);
  const loss=model=>mean(validation.map(r=>Math.abs(evaluate(model,r.x)-r.y)));
  const base=q.features,terms=new Map();
  for(const a of base)for(const b of base)for(const degree of [a+b,a+b+1])
    if(!base.includes(degree))terms.set(degree,null);
  for(const r of q.reports)if(r.method&&r.status==='replicated')
    for(const k of r.method.features)if(!base.includes(k))terms.set(k,r.method.id);
  const previous=fit(train,base);
  const before=loss(previous);
  let best;
  for(const [k,origin] of terms){
    const features=[...base,k],candidate=fit(train,features),error=loss(candidate);
    if(!best||error<best.error)best={features,error,origin};
  }
  if(!best)return null;
  const model=fit(data,best.features);
  const body=model.weights.map((w,i)=>'('+w+')*x**'+model.features[i]).join('+');
  const source='export function predict(xs){return xs.map(x=>Math.max(0,Math.min(1,'+body+')))}';
  const revision=++q.revision;
  const id=stableId('algorithm',c.id,revision,source);
  const incumbent=q.tool?loss(q.tool.model):before;
  const accepted=Number.isFinite(best.error)&&best.error<Math.min(before,incumbent)-.0001;
  return {id,author:c.id,basis:[...base],parent:q.tool?.id??q.inheritedFrom,revision,source,features:[...best.features],
    model,usedMethod:best.origin,localBefore:before,incumbentLoss:incumbent,localAfter:best.error,accepted,recursive};
}

export function install(c,item){
  if(!item.accepted||item.author!==c.id||item.revision!==mind(c).revision)return false;
  const q=mind(c);
  q.tool=structuredClone(item);
  if(item.recursive){
    q.features=[...item.features];
    q.prediction=null;
  }
  return true;
}

// Inheritance concerns the representation alone. A child learns new
// coefficients and has no access to the parent's personal evidence.
export function inherit(child,parent,item=mind(parent)?.tool){
  if(!item?.accepted||!item.recursive||item.author!==parent.id)return false;
  const q=initInquiry(child);
  q.inheritedFrom=item.id;
  q.features=[...item.features];
  q.prediction=null;
  return true;
}
