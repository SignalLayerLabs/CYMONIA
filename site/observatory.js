const $=id=>document.getElementById(id);
const fmt=n=>Number.isFinite(n)?n.toFixed(5):'—';
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const element=(tag,text)=>{
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  return node;
};
function row(table,items){
  const tr=$(table).tBodies[0].insertRow();
  for(const item of items)tr.insertCell().textContent=item;
}
function list(id,items){
  const dl=element('dl');
  for(const [key,value] of items)dl.append(element('dt',key),element('dd',value));
  $(id).replaceChildren(dl);
}
async function load(file){
  const response=await fetch('./research/'+file+'.json');
  if(!response.ok)throw Error('Missing data');
  return response.json();
}
function graph(target,series){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 490 230');
  svg.setAttribute('role','img');
  svg.setAttribute('aria-label','Mean absolute error by round. Numerical data in archive.');
  function add(tag,attrs,label){
    const node=document.createElementNS(svg.namespaceURI,tag);
    for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
    if(label!=null)node.textContent=label;
    svg.append(node);
  }
  const max=Math.ceil(Math.max(...Object.values(series).flat())*50)/50||.02;
  const x=i=>52+i*420/35,y=v=>197-v/max*178;
  for(let i=0;i<5;i++){
    const v=max*i/4;
    add('path',{d:'M52 '+y(v)+' H472',stroke:'#384951'});
    add('text',{x:0,y:y(v)+4},v.toFixed(3));
  }
  for(const r of [1,6,12,18,24,30,36])add('text',{x:x(r-1),y:219,'text-anchor':'middle'},r);
  for(const [arm,values] of Object.entries(series)){
    const points=values.map((v,i)=>x(i)+','+y(v)).join(' ');
    add('polyline',{points,fill:'none',stroke:'currentColor',class:arm,'stroke-width':2,'stroke-linejoin':'round'});
  }
  $(target).replaceChildren(svg);
}

function overview({protocol,runs,contrasts,supported},replica){
  const series={};
  for(const [arm,label] of Object.entries(protocol.conditions)){
    const group=runs.filter(r=>r.condition===arm);
    series[arm]=group[0].trajectory.map((_,i)=>mean(group.map(r=>r.trajectory[i])));
    row('comparison',[arm+' · '+label,fmt(mean(group.map(r=>r.mae))),fmt(mean(group.map(r=>r.inverse)))]);
    const key=element('span',arm);
    key.className=arm;
    $('legend').append(key);
    $('arm').add(new Option(arm+' · '+label,arm));
  }
  graph('chart',series);
  for(const seed of protocol.seeds)$('seed').add(new Option(seed,seed));
  $('arm').value='F';
  const delta=contrasts[0].effect;
  $('finding').textContent='The primary hypothesis was '+(supported?'supported. ':'unsupported. ')+
    'Adaptive prediction (C) had '+fmt(Math.abs(delta))+(delta>0?' higher':' lower')+
    ' mean error than case recall (B). Each resident faced 24 hidden settings after 36 rounds.';
  for(const [i,t] of [...contrasts,replica.contrast].entries()){
    row('effects',[i===0?'Primary':i===contrasts.length?'New seeds':'Secondary',t.left+' − '+t.right,
      fmt(t.effect),t.interval.map(fmt).join(' to '),fmt(t.p)]);
  }
  const changes=runs.filter(r=>r.condition==='F');
  const total=key=>changes.reduce((n,r)=>n+r[key],0);
  const births=replica.interventions.filter(i=>i.birth.inherited);
  $('followup').textContent='In F, '+total('improved')+' of '+total('architectureChanges')+
    ' installed feature changes reduced held-out error in the paired refit. '+total('regressions')+
    ' increased it. The replication used eight new seeds. In a separate induced birth test, '+
    births.filter(i=>i.birth.inherited.mae<i.birth.control.mae).length+' of '+births.length+
    ' children benefited from inheriting a feature set. No spontaneous births occurred in the pilot.';
}

function display(seed,arm,data){
  const id=$('resident').value;
  const i=data.people.findIndex(p=>p.id===id);
  const person=data.people[i],final=data.final[i];
  $('case').dataset.selection=[seed,arm,id].join('-');
  graph('curve',{[arm]:data.curves[i]});
  $('individual').textContent='Final error '+fmt(final.mae)+' · inverse control '+fmt(final.inverse)+
    ' · early to late prediction gain '+fmt(final.adaptation);
  const dev=final.development;
  list('mind',[
    ['Learning controller',dev?'Adaptive v'+dev.version:'Original'],
    ['Personally retained readings',final.readings],['Reports in memory',final.heard],
    ['Trust checks',final.corroborated+final.contradictions],
    ['Affect',fmt(dev?.affect)],['Surprise',fmt(dev?.surprise)],
    ['Action forecast Brier score',fmt(dev?.meanBrier)],['Active goal',dev?.goal?.type??'—'],
    ['Polynomial powers',['C','D','E','F'].includes(arm)?person.features.join(', '):'—']
  ]);
  const trials=data.proposals.filter(p=>p.author===id);
  $('trials').replaceChildren();
  if(!trials.length)$('trials').textContent='No program trials for this resident.';
  for(const t of trials){
    const details=element('details');
    details.append(element('summary','Round '+t.round+' · v'+t.revision+' · '+(t.accepted?'installed':'declined')+
      ' · program gain '+fmt(t.advantage)));
    details.append(element('p',t.id+' · parent '+(t.parent||'none')+' · borrowed method '+(t.usedMethod||'none')));
    details.append(element('p','Local error '+fmt(t.localBefore)+' → '+fmt(t.localAfter)+
      ' · external refit '+fmt(t.oldError)+' → '+fmt(t.newError)));
    details.append(element('pre',t.source));
    $('trials').append(details);
  }
  $('history').tBodies[0].replaceChildren();
  for(const t of data.trace.filter(t=>t.actor===id))
    row('history',[t.round,t.minute,fmt(t.x),fmt(t.expected),fmt(t.y),fmt(Math.abs(t.expected-t.y)),t.method??'—']);
  const edges=new Map();
  for(const t of data.transfers){
    const key=t.from.slice(-3)+' → '+t.to.slice(-3);
    edges.set(key,(edges.get(key)??0)+1);
  }
  $('social').textContent=data.transfers.length+' addressed reports across this world. The sender and recipient are observed. Trust is a computed belief.';
  list('network',edges.size?[...edges]:[['No transfers','—']]);
  const bonds=Object.entries(person.relationships).map(([other,b])=>[other,'trust '+fmt(b.trust)]);
  list('relationships',bonds.length?bonds:[['No contacts','—']]);
  $('inspect').textContent=JSON.stringify(person,null,2);
  const link=element('a','Download this seed’s evidence');
  link.href='./research/seed-'+seed+'.json';
  $('evidence').replaceChildren(link);
}

const cache=new Map();
let request=0;
async function select(){
  const token=++request,seed=$('seed').value,arm=$('arm').value;
  if(!cache.has(seed))cache.set(seed,load('seed-'+seed));
  const records=await cache.get(seed);
  if(request!==token)return;
  const data=records[arm],old=$('resident').value;
  $('resident').replaceChildren();
  for(const p of data.people)$('resident').add(new Option(p.id,p.id));
  if(data.people.some(p=>p.id===old))$('resident').value=old;
  display(seed,arm,data);
}

function failed(){
  $('status').hidden=false;
  $('status').textContent='The research archive could not be loaded. Reload to try again.';
  $('archive').hidden=true;
}
try{
  overview(...await Promise.all([load('index'),load('replication')]));
  await select();
  $('status').hidden=true;
  $('archive').hidden=false;
  for(const id of ['seed','resident','arm'])$(id).onchange=()=>select().catch(failed);
}catch{failed();}
