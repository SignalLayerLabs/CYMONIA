import {SovereignRenderer,worldMinute,citizenPosition} from './sovereign-renderer.js';
import {ObserverConnection,CONNECTION} from './observer-connection.js';
import {observerConceptView} from './observer-concepts.js';
import {ACTION_TYPES_VISUAL,EVENT_ACTION_VISUAL,actionImageHTML} from './action-visuals.js';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ICON=Object.fromEntries(ACTION_TYPES_VISUAL.map(type=>[type,'']));
const scenes=new WeakSet();
const state={world:null,citizenLabels:new Map(),selected:null,renderer:null,myAvatar:null,keys:new Set(),lastFrame:performance.now(),lastHud:0,connection:null,mode:CONNECTION.CONNECTING};
async function getJSON(url,opts={}){const r=await fetch(url,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(20000),...opts});if(!r.ok)throw new Error(`${r.status}`);return r.json();}
function dateLabel(min){const m=Math.max(0,Math.floor(min)),year=Math.floor(m/525600)+1,rem=m%525600,day=Math.floor(rem/1440)+1,hour=Math.floor((rem%1440)/60),minute=rem%60;return `YEAR ${year} · DAY ${day} · ${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;}
function climateState(w){const minute=worldMinute(w),dayPhase=Number(w.environment?.dayPhase??((minute%1440)/1440)),seasonPhase=Number(w.environment?.seasonPhase??((minute%525600)/525600)),temperature=Number(w.environment?.temperatureC??18),rain=Number(w.environment?.precipitation??0),seasons=['DEEPWINTER','THAW','HIGHSUN','HARVEST'],season=seasons[Math.floor((((seasonPhase+.125)%1)+1)%1*4)%4];return{dayPhase,season,temperature,rain,night:dayPhase<.21||dayPhase>.79};}
function indexCitizenLabels(citizens){
  let number=0;
  // The replacement cohort gets the first numbers. The roster then appends
  // new citizens and retains those who have died.
  const roster=[...citizens.filter(c=>c.kind==='SYSTEM_RECOVERY'),...citizens.filter(c=>c.kind!=='SYSTEM_RECOVERY')];
  return new Map(roster.map(citizen=>[citizen.id,citizen.kind==='HUMAN_LINKED'
    ?citizen.selfName||citizen.observerDisplayName||citizen.id
    :String(++number).padStart(2,'0')]));
}
function citizenLabel(id){return state.citizenLabels.get(id)||id;}
function goalLabel(g){if(!g)return 'No long-term goal exposed';if(typeof g==='string')return g;const actions=Array.isArray(g.actionTypes)?g.actionTypes:[],concepts=Array.isArray(g.concepts)?g.concepts:[];return [actions.length?actions.join(' → '):'',concepts.length?`concepts ${concepts.join(', ')}`:''].filter(Boolean).join(' · ')||'Self-directed';}
function modeLabel(mode){return({[CONNECTION.LIVE]:'LIVE · CANONICAL WORLD',[CONNECTION.DEGRADED]:'DEGRADED · LAST CANONICAL STATE',[CONNECTION.REPLAY]:'OFFLINE · GENESIS REPLAY',[CONNECTION.RECONNECTING]:'RECONNECTING TO CANONICAL WORLD',[CONNECTION.CONNECTING]:'CONNECTING TO CANONICAL WORLD'})[mode]||mode;}
function setConnectionMode(mode,detail){state.mode=mode;const badge=document.querySelector('.truth-badge');if(badge)badge.dataset.mode=mode;$('truthText').textContent=mode===CONNECTION.LIVE&&scenes.has(state.world)?'LIVE · LOADING DETAILS':modeLabel(mode);$('worldStatus').textContent=mode===CONNECTION.LIVE?'CANONICAL WORLD':mode;if(mode===CONNECTION.DEGRADED&&detail?.retryInMs)$('worldStatus').textContent=`RETRY ${Math.ceil(detail.retryInMs/1000)}s`;if(!$('societyHistory').hidden&&$('historyCategory').value==='dialogue')renderHistory();}
function renderWorldPresentation(frame){
  const canvas=$('worldPresentation');
  if(!canvas)return;
  canvas.hidden=true;
  if(!frame||!Number.isSafeInteger(frame.width)||!Number.isSafeInteger(frame.height)||
    frame.width<=0||frame.height<=0||frame.width*frame.height>160*160||
    typeof frame.rgba!=='string'||frame.rgba.length!==4*Math.ceil(frame.width*frame.height*4/3))return;
  try{
    const bytes=atob(frame.rgba);
    if(bytes.length!==frame.width*frame.height*4)return;
    const pixels=Uint8ClampedArray.from(bytes,value=>value.charCodeAt(0));
    canvas.width=frame.width;canvas.height=frame.height;
    canvas.getContext('2d').putImageData(new ImageData(pixels,frame.width,frame.height),0,0);
    canvas.hidden=false;
  }catch{return;}
}
function acceptWorld(world,meta={}){if(world===state.world)return;state.citizenLabels=indexCitizenLabels(world.citizens);if(meta.canonical&&!scenes.has(world))rememberDialogue(world);state.world=world;state.renderer?.setState(world);renderWorldPresentation(world.presentation?.frame);state.renderer?.setOwnedCitizen?.(state.myAvatar?.citizenId||null);$('worldLoader')?.classList.add('ready');renderAll();}
function renderTop(){
  const w=state.world;if(!w)return;
  const living=w.citizens.filter(c=>c.alive).length,embodied=w.citizens.length,human=w.citizens.filter(c=>c.kind==='HUMAN_LINKED').length,climate=climateState(w),visibility=state.renderer?.populationVisibility?.()||{visible:living,total:living};
  $('populationValue').textContent=living;
  if($('populationLabel')){
    $('populationLabel').textContent=`${visibility.visible} / ${living} IN VIEW`;
    $('populationLabel').title=`${living} living · ${embodied} total · ${w.citizens.filter(c=>c.kind==='GENESIS').length} Genesis · ${human} human avatars`;
  }
  $('structureValue').textContent=(w.buildings||[]).length;
  $('organizationValue').textContent=(w.organizations||[]).length;
  $('environmentValue').textContent=`${Math.round(climate.temperature)}° ${climate.season}`;
  $('weatherValue').textContent=climate.rain>.08?`RAIN ${Math.round(climate.rain*100)}%`:climate.night?'NIGHT':'CLEAR';
  // The date, actions and positions describe the same confirmed snapshot.
  $('worldDate').textContent=dateLabel(worldMinute(w));
  $('miniMode').textContent=state.mode===CONNECTION.LIVE?'LIVE':'OBSERVER';
  renderMyAvatarStatus();
}
function significantHistory(w){const rows=[...(w.history||[])];const rank={conflict:9,life:8,construction:8,society:8,culture:8,language:7,knowledge:7,genesis:6};return rows.sort((a,b)=>(b.worldMinute-a.worldMinute)||(rank[b.category]||0)-(rank[a.category]||0)).slice(0,14);}
function renderActivity(){
  const w=state.world;if(!w)return;
  const now=worldMinute(w);
  const actionRank={BUILD:0,MOVE:1,EXPERIMENT:2,GATHER:3,ASSEMBLE:4,WORKSHOP:4,COMMUNICATE:5,TEACH:6,CARE:7,REST:8,SLEEP:9};
  const rows=w.citizens
    .filter(c=>c.alive&&c.currentAction)
    .sort((a,b)=>(actionRank[a.currentAction.type]??20)-(actionRank[b.currentAction.type]??20)||a.currentAction.endsWorldMinute-b.currentAction.endsWorldMinute)
    .slice(0,9);

  const live=rows.map(c=>{
    const a=c.currentAction,span=Math.max(1,a.endsWorldMinute-a.startedWorldMinute),progress=clamp((now-a.startedWorldMinute)/span*100,0,100);
    return `<button class="activity-row" data-citizen="${esc(c.id)}"><span class="action-visual-cell">${actionImageHTML(a.type)}</span><div><b>${esc(citizenLabel(c.id))}</b><small>${esc(a.type.toLowerCase())} · ${esc(a.purpose||'self-directed')}</small><i class="action-progress"><i class="action-progress-fill" style="width:${progress.toFixed(1)}%"></i></i></div></button>`;
  }).join('');

  const history=significantHistory(w).slice(0,5);
  const past=history.map(e=>{const action=EVENT_ACTION_VISUAL[e.type]||(e.category==='construction'?'BUILD':e.category==='conflict'?'ATTACK':e.category==='knowledge'?'EXPERIMENT':e.category==='language'?'COMMUNICATE':'OBSERVE');return `<button class="activity-row" data-event="${esc(e.eventId)}"><span class="action-visual-cell">${actionImageHTML(action)}</span><div><b>${esc(e.label)}</b><small>${esc(e.date?.label||dateLabel(e.worldMinute))} · ${esc(e.category)}</small></div></button>`;}).join('');

  $('activityList').innerHTML=(live+past)||'<div class="activity-row"><span>…</span><div><b>Quiet interval</b><small>No significant canonical event right now.</small></div></div>';
}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
function objectLabel(id){const o=state.world?.objects?.find(x=>x.id===id);return o?`${o.kind} × ${Number(o.quantity||1).toFixed(Number(o.quantity)%1?1:0)}`:citizenLabel(id);}
function relationRows(c){return Object.entries(c.relationships||{}).sort(([,a],[,b])=>Math.max(Math.abs(b.trust||0),Math.abs(b.affection||0),Math.abs(b.fear||0))-Math.max(Math.abs(a.trust||0),Math.abs(a.affection||0),Math.abs(a.fear||0))).slice(0,10);}
function renderInspector(){const w=state.world;if(!w)return;const c=w.citizens.find(x=>x.id===state.selected),b=w.buildings?.find(x=>x.id===state.selected),p=w.projects?.find(x=>x.id===state.selected),d=w.resourceDeposits?.find(x=>x.id===state.selected);
  const object=state.selected&&!c&&!b&&!p&&!d?w.objects?.find(o=>o.id===state.selected):null;
  if(!c&&!b&&!p&&!d&&!object){$('inspector').hidden=true;return}$('inspector').hidden=false;
  if(object){
    const origin=object.provenance;
    $('inspectorBody').innerHTML=`<span class="eyebrow">PHYSICAL OBJECT</span><h2>${esc(object.kind)}</h2>
      <p>${esc(object.material)} · ${Number(object.quantity).toFixed(2)} units</p>
      ${origin?.type==='RESIDENT_CODE'?`<p>Programmed by ${esc(citizenLabel(origin.actorId))} · ${esc(dateLabel(origin.minute))}</p>`:''}
      <small>${esc(object.id)}</small>`;
    return;
  }
  if(c&&scenes.has(w)){
    $('inspectorBody').innerHTML=`<h2>${esc(citizenLabel(c.id))}</h2><p role="status">Loading citizen details…</p>`;
    return;
  }
  if(b){
    const provenance=b.provenance||{};
    if(provenance.type==='RESIDENT_CODE'){
      $('inspectorBody').innerHTML=`<span class="eyebrow">PROGRAMMED STRUCTURE</span><h2>${esc(b.kind)}</h2>
        <p>Programmed by ${esc(citizenLabel(provenance.actorId))} · ${esc(dateLabel(provenance.minute))}</p>
        <p>${Number(b.massKg)} kg · footprint radius ${Number(b.footprintRadius)}</p>
        <p>Thermal protection ${Math.round(Number(b.protection?.thermal||0)*100)}% · rain protection ${Math.round(Number(b.protection?.precipitation||0)*100)}%</p>
        <p>${b.occupants?.length||0} present · ${Math.round(b.use?.minutes||0)} minutes of use</p>
        <small>${esc(b.id)}</small>`;
      return;
    }
    const project=w.projects?.find(x=>x.id===(provenance.projectId||b.projectId));

    const initiatorId=
      provenance.initiatorId||
      project?.initiatorId||
      null;

    const completedById=
      provenance.completedByCitizenId||
      project?.completedByCitizenId||
      null;

    const contributorIds=[
      ...new Set(
        (
          provenance.contributorIds||
          project?.contributorIds||
          [initiatorId]
        ).filter(Boolean)
      )
    ];

    const contributionMinutes={
      ...(project?.contributionMinutesByCitizenId||{}),
      ...(provenance.contributionMinutesByCitizenId||{})
    };

    const personLabel=id=>id?citizenLabel(id):'Unknown';

    const why=
      provenance.whySummary||
      project?.whySummary||
      null;

    const demandEvidence=
      provenance.demandEvidence||
      project?.demandEvidence||
      null;

    const whyConceptIds=[
      ...new Set(
        (
          provenance.whyConceptIds||
          project?.whyConceptIds||
          []
        ).filter(Boolean)
      )
    ];

    const materials=Object.entries(b.materials||{});

    const contributorsHtml=contributorIds.length
      ? contributorIds.map(id=>{
          const minutes=Math.round(Number(contributionMinutes[id])||0);
          const isInitiator=id===initiatorId;
          const isCompleter=id===completedById;

          return `<div class="inspector-person">
            <b>${esc(personLabel(id))}</b>
            <small>
              ${isInitiator?'initiator':''}
              ${isInitiator&&isCompleter?' · ':''}
              ${isCompleter?'completed structure':''}
              ${minutes?` · ${minutes} min contributed`:''}
            </small>
          </div>`;
        }).join('')
      : '<p>No individual contribution record is available for this legacy structure.</p>';

    $('inspectorBody').innerHTML=`
      <span class="eyebrow">PHYSICAL STRUCTURE</span>
      <h2>${esc(b.id)}</h2>

      <p>
        Completed at world minute ${esc(b.createdWorldMinute)}.
        This is a canonical structure created from real materials and construction work.
      </p>

      <div class="inspector-grid">
        <div>
          <b>${Math.round(Number(b.massKg)||0)} kg</b>
          <small>incorporated mass</small>
        </div>
        <div>
          <b>${contributorIds.length}</b>
          <small>contributors</small>
        </div>
        <div>
          <b>${Number(b.footprintRadius||0).toFixed(1)}</b>
          <small>physical footprint</small>
        </div>
        <div>
          <b>${esc(provenance.terrainKind||project?.terrainKind||'unknown')}</b>
          <small>foundation terrain</small>
        </div>
      </div>

      <div class="inspector-section">
        <span class="eyebrow">WHY WAS IT BUILT?</span>
        <h3>${esc(why||'Purpose not explicitly recorded')}</h3>
        ${
          whyConceptIds.length
            ? `<p>${whyConceptIds.map(id=>`<span class="tag">${esc(id)}</span>`).join('')}</p>`
            : `<p>This structure predates explicit purpose provenance or no purpose concept was retained.</p>`
        }
        ${demandEvidence?`
          <p>
            <span class="tag">demand ${Math.round(Number(demandEvidence.score||0)*100)}%</span>
            <span class="tag">known structures ${Number(demandEvidence.knownStructures||0)}</span>
            <span class="tag">local structures ${Number(demandEvidence.localStructures||0)}</span>
            <span class="tag">local population evidence ${Number(demandEvidence.localPopulation||0)}</span>
            <span class="tag">vacancy ${Math.round(Number(demandEvidence.vacancyRatio||0)*100)}%</span>
          </p>
        `:''}
      </div>

      <div class="inspector-section">
        <h3>People</h3>

        <p>
          <b>Initiated by:</b>
          ${esc(personLabel(initiatorId))}
        </p>

        ${
          completedById
            ? `<p><b>Completed by:</b> ${esc(personLabel(completedById))}</p>`
            : ''
        }

        <div class="inspector-contributors">
          ${contributorsHtml}
        </div>
      </div>

      <div class="inspector-section">
        <h3>Materials</h3>
        ${
          materials.length
            ? materials.map(([material,quantity])=>
                `<span class="tag">${esc(material)} × ${esc(quantity)}</span>`
              ).join('')
            : '<p>No incorporated-material breakdown exposed.</p>'
        }
      </div>

      <div class="inspector-section">
        <h3>Protection</h3>
        <span class="tag">
          thermal ${Math.round(Number(b.protection?.thermal||0)*100)}%
        </span>
        <span class="tag">
          rain ${Math.round(Number(b.protection?.precipitation||0)*100)}%
        </span>
      </div>

      <div class="inspector-section">
        <h3>Actual use</h3>
        <span class="tag">${Math.round(Number(b.use?.minutes||0))} min occupied</span>
        <span class="tag">${Math.round(Number(b.use?.sleepMinutes||0))} min rest / sleep</span>
        <span class="tag">${Number(b.use?.visits||0)} use sessions</span>
        ${(b.use?.frequentUsers||[]).length?`<p>${b.use.frequentUsers.map(u=>`<span class="tag">${esc(personLabel(u.citizenId))} · ${Math.round(u.minutes)} min</span>`).join('')}</p>`:'<p>No persistent use pattern yet.</p>'}
        <p><small>Use is evidence of habitation, not ownership.</small></p>
      </div>

      <div class="inspector-section">
        <h3>Canonical provenance</h3>
        <span class="tag">${esc(provenance.projectId||project?.id||'unknown project')}</span>
        <span class="tag">${esc(provenance.designId||b.designId||project?.designId||'unknown design')}</span>
      </div>
    `;

    return;
  }if(p){const progress=p.workRequiredMinutes?Math.round(p.workDoneMinutes/p.workRequiredMinutes*100):0;$('inspectorBody').innerHTML=`<span class="eyebrow">CONSTRUCTION PROJECT</span><h2>${esc(p.id)}</h2><div class="inspector-grid"><div><b>${progress}%</b><small>work</small></div><div><b>${esc(p.phase||'site')}</b><small>physical phase</small></div><div><b>${(p.contributorIds||[]).length}</b><small>contributors</small></div><div><b>${(p.stagedMaterialObjectIds||p.materialObjectIds||[]).length}</b><small>staged material lots</small></div></div><p>This site is canonical. Materials are physically staged here and work advances through site, foundation, frame, roof and enclosure before completion.</p>`;return}if(d){$('inspectorBody').innerHTML=`<span class="eyebrow">NATURAL RESOURCE</span><h2>${esc(String(d.type).toUpperCase())}</h2><div class="inspector-grid"><div><b>${Math.round(d.quantity)}</b><small>quantity</small></div><div><b>${Number(d.position.x).toFixed(1)}, ${Number(d.position.y).toFixed(1)}</b><small>location</small></div></div><p>This marker represents a canonical resource deposit, not decorative scenery.</p>`;return}
  const k=Array.isArray(c.knowledge)?c.knowledge:Array.isArray(c.knowledge?.items)?c.knowledge.items:[],conceptViews=k.map(entry=>observerConceptView(w,c,entry)),conceptById=new Map(conceptViews.map(v=>[v.canonicalId,v])),age=(c.body.ageMinutes/525600).toFixed(1),a=c.currentAction,rels=relationRows(c),poss=(c.possessions||[]).slice(0,12),psych=Object.entries(c.psychology||{}).filter(([,v])=>typeof v==='number').sort((a,b)=>b[1]-a[1]).slice(0,7);
  const devices=(w.objects||[]).filter(object=>object.holderId===c.id&&object.workshop).slice(-4);
  const workshop=devices.length?`<div class="inspector-section"><h3>Programmable devices</h3>${devices.map(({workshop:device})=>
    `<h4>${esc(device.name)}</h4><small>JavaScript · v${Number(device.revision||1)} · ${Number(device.runCount||0)} runs</small><pre class="device-code"><code>${esc(device.code)}</code></pre>`
  ).join('')}</div>`:'';
  $('inspectorBody').innerHTML=`<span class="eyebrow">${esc(c.kind)} · ${c.alive?'ALIVE':'DEAD'}</span><h2>${esc(citizenLabel(c.id))}</h2>${Number.isSafeInteger(c.lifeSince)?`<button class="tag" data-life-record>Life in CYMONIA · ${esc(dateLabel(c.lifeSince))}</button>`:''}${c.returned?`<p>Returned to life · ${esc(dateLabel(c.returned.returnMinute))}</p>
  <small>Death · ${esc(dateLabel(c.returned.deathMinute))} · ${esc(String(c.returned.cause).replaceAll('_',' '))}<br>
  Final calories ${Math.round(c.returned.conditions.calories)} · hydration ${Math.round(c.returned.conditions.hydration)} · sleep pressure ${Math.round(c.returned.conditions.sleepPressure)}</small>`:''}<div class="inspector-grid"><div><b>${age}</b><small>years</small></div><div><b>${Math.round(c.body.health)}%</b><small>health</small></div><div><b>${Math.round(c.body.hydration)}%</b><small>water</small></div><div><b>${Math.round(c.body.calories)}%</b><small>energy</small></div></div><div class="inspector-section"><span class="eyebrow">CURRENT ACTION</span><h3>${esc(a?.type||'IDLE / THINKING')}</h3><p>${esc(a?.purpose||'No public physical action recorded.')}</p>${a?.physicalOperation?`<p><b>${esc(a.physicalOperation.primitive)}</b> · ${Number(a.physicalOperation.stepIndex)+1}/${a.physicalOperation.stepCount}</p><p>Target: ${esc(objectLabel(a.physicalOperation.targetId))}</p>`:a?.targetId?`<p>Target: ${esc(objectLabel(a.targetId))}</p>`:''}${a?.procedureId?`<p>Procedure: ${esc(a.procedureId)}</p>`:''}${a?`<button class="tag" data-why-action="${esc(a.id)}">WHY?</button>`:''}</div><div class="inspector-section"><h3>Current goal</h3><p>${esc(goalLabel(c.activeGoal))}</p></div><div class="inspector-section"><h3>Body / exposure</h3><span class="tag">sleep ${Math.round(c.body.sleepPressure||0)}%</span><span class="tag">temperature ${Number(c.body.temperatureC||36.6).toFixed(1)}°C</span><span class="tag">terrain ${esc(c.body.exposure?.terrain||'unknown')}</span><span class="tag">rain exposure ${Math.round((c.body.exposure?.rainExposure||0)*100)}%</span><span class="tag">injuries ${Number(c.body.injuries||0)}</span><span class="tag">diseases ${Number(c.body.diseases||0)}</span></div><div class="inspector-section"><h3>Mind / traits</h3>${psych.map(([name,v])=>`<span class="tag">${esc(name)} ${Math.round(v*100)}%</span>`).join('')||'<p>No public trait state.</p>'}</div><div class="inspector-section"><h3>Known concepts</h3>${conceptViews.length?conceptViews.slice(0,28).map(v=>`<span class="tag concept-tag" title="${esc(v.tooltip)}">${esc(v.label)}</span>`).join(''):`<p>${c.knowledge?.count!=null?`${c.knowledge.count} private concepts`:'No exposed concepts yet.'}</p>`}</div><div class="inspector-section"><h3>Personal procedures · ${Number(c.procedureCount||0)}</h3>${(c.procedures||[]).filter(p=>p.active).slice(-8).map(p=>`<p><button class="tag" data-event="${esc(p.evidenceEventId||p.createdEventId||p.id)}">${esc(p.id)}</button><small> ${Math.round(p.confidence*100)}% confidence · ${Number(p.successCount||0)} successes · ${Number(p.failureCount||0)} failures</small></p>`).join('')||'<p>No remembered physical procedures.</p>'}</div><div class="inspector-section"><h3>Language</h3>${Object.entries(c.language?.lexicon||{}).slice(0,18).map(([concept,token])=>{const v=conceptById.get(concept)||observerConceptView(w,c,{concept,confidence:null,provenance:[]});return `<span class="tag concept-word" title="${esc(v.tooltip)}">${esc(token)} ↔ ${esc(v.label)}</span>`;}).join('')||'<p>No stable coined lexicon yet.</p>'}</div><div class="inspector-section"><h3>Relationships</h3>${rels.map(([id,r])=>`<span class="tag">${esc(citizenLabel(id))} · trust ${Math.round((r.trust||0)*100)} · affection ${Math.round((r.affection||0)*100)} · fear ${Math.round((r.fear||0)*100)}</span>`).join('')||'<p>No significant public relationship data yet.</p>'}</div><div class="inspector-section"><h3>Possessions</h3>${poss.map(id=>`<span class="tag">${esc(objectLabel(id))}</span>`).join('')||'<p>No individually held objects.</p>'}</div>${workshop}`;}
const DIALOGUE_SIGNALS={
  attention:'Calls for attention',danger:'Warns of danger',need:'Signals a need',
  point:'Points something out',accept:'Signals acceptance',reject:'Signals rejection',
};
const DIALOGUE_STANCES={
  supports:'Expresses support',opposes:'Expresses opposition',uncertain:'Expresses uncertainty',
  sacred:'Describes something as sacred',taboo:'Describes something as forbidden',causal:'Shares a proposed cause',
  identity:'Shares a belief about identity',normative:'Shares a belief about how things should be',
};

const DIALOGUE_CACHE_KEY='cymonia-observer-dialogue-v1';
const DIALOGUE_CACHE_LIMIT=96;
let dialogueSnapshot=null;

function readDialogueCache(){
  try{
    const cached=JSON.parse(localStorage.getItem(DIALOGUE_CACHE_KEY));
    if(cached&&typeof cached.worldId==='string'&&Number.isSafeInteger(cached.minute)&&
      Array.isArray(cached.rows)&&cached.rows.length<=DIALOGUE_CACHE_LIMIT)return cached;
  }catch{}
  return null;
}

function rememberDialogue(world){
  const minute=world.clock.worldMinute;
  if(dialogueSnapshot?.numbered&&dialogueSnapshot.worldId===world.worldId&&dialogueSnapshot.minute===minute)return;
  dialogueSnapshot={worldId:world.worldId,minute,numbered:true,rows:dialogueRows(world)};
  try{localStorage.setItem(DIALOGUE_CACHE_KEY,JSON.stringify(dialogueSnapshot));}catch{}
}

function dialogueRows(world){
  const entries=world.dialogue?.entries?.slice(0,DIALOGUE_CACHE_LIMIT)||[],referents=world.dialogue?.referents||{};
  const citizens=new Map((world?.citizens||[]).map(citizen=>[citizen.id,citizen]));
  const topicLabels=new Map();
  function topics(ids,citizenId){
    const citizen=citizens.get(citizenId),knowledge=Array.isArray(citizen?.knowledge)?citizen.knowledge:citizen?.knowledge?.items||[];
    return [...new Set((ids||[]).filter(Boolean).map(concept=>{
      const key=`${citizenId}|${concept}`;
      if(topicLabels.has(key))return topicLabels.get(key);
      const entry=knowledge.find(item=>item.concept===concept);
      const entityId=Object.hasOwn(referents,concept)?referents[concept]:null;
      const evidence=entityId?{...entry,concept,provenance:[{entityId},...(entry?.provenance||[])]}:entry||{concept};
      const {label}=observerConceptView(world,citizen,evidence);
      const topic=label==='Unknown observed concept'?null:label;
      topicLabels.set(key,topic);
      return topic;
    }).filter(Boolean))].join(' · ');
  }
  return entries.map(entry=>{
    const sender=citizenLabel(entry.senderId),receiver=citizenLabel(entry.receiverId);
    const speakers=`${sender} → ${receiver}`;
    const about=topics(entry.senderConcepts,entry.senderId);
    let interpreted='',line;
    if(entry.kind==='speech'){
      line=`“${(entry.words||[]).filter(Boolean).join(' ')}”`;
      if(entry.receiverConcepts?.some(Boolean)){
        const meaning=topics(entry.receiverConcepts,entry.receiverId);
        if(meaning&&meaning!==about)interpreted=`Listener understood: ${meaning}`;
        else if(entry.receiverConcepts.length<entry.words.length||entry.receiverConcepts.some(value=>!value))interpreted='Listener recognized some words';
      }else if(entry.receiverConcepts?.length)interpreted='Listener did not recognize the words';
    }else if(entry.kind==='signal')line=DIALOGUE_SIGNALS[entry.signal]||'Makes a signal';
    else if(entry.kind==='belief')line=DIALOGUE_STANCES[entry.stance]||'Shares a belief';
    else if(entry.kind==='lesson')line='Teaches a concept';
    else line=entry.imperfect?'Teaches a variation of a procedure':'Teaches a procedure';
    return {speakers,line,about,interpreted,when:dateLabel(entry.worldMinute),
      senderId:entry.senderId,receiverId:entry.receiverId,signal:entry.signal,stance:entry.stance};
  });
}

function renderDialogue(query){
  const timeline=$('historyTimeline');
  if(scenes.has(state.world)){timeline.innerHTML='<p role="status">Loading conversations…</p>';return;}
  let entries=dialogueSnapshot?.rows||[];
  if(entries.length&&!dialogueSnapshot.numbered){
    const cachedLabel=(id,oldName)=>state.citizenLabels.get(id)||(id?.startsWith('human:')?(oldName||id):'Citizen');
    entries=entries.map(row=>{
      const [oldSender,oldReceiver]=row.speakers.split(' → ');
      return {...row,speakers:`${cachedLabel(row.senderId,oldSender)} → ${cachedLabel(row.receiverId,oldReceiver)}`};
    });
  }
  if(!entries.length){
    const waiting=state.mode===CONNECTION.CONNECTING||state.mode===CONNECTION.RECONNECTING;
    const message=waiting?'Loading the world’s conversations…':state.mode===CONNECTION.LIVE?
      'No recent conversations have been recorded.':'Live conversations are unavailable while the Observer reconnects to the world.';
    timeline.innerHTML=`<p role="status">${message}</p>`;
    return;
  }
  const offline=state.mode!==CONNECTION.LIVE;
  const notice=offline?`<p role="status">Last confirmed conversations · ${esc(dateLabel(dialogueSnapshot.minute))}</p>`:'';
  const rows=entries.filter(entry=>!query||Object.values(entry).some(value=>String(value??'').toLowerCase().includes(query)));
  timeline.innerHTML=notice+(rows.length?rows.map(({speakers,line,about,interpreted,when})=>
    `<article class="history-entry dialogue-entry"><span class="history-date">${esc(when)}</span>
      <i class="history-node" aria-hidden="true"></i><div><b>${esc(speakers)}</b>
      <p class="dialogue-line">${esc(line)}</p>
      ${about?`<small>Observer reading: ${esc(about)}</small>`:''}
      ${interpreted?`<small>${esc(interpreted)}</small>`:''}</div></article>`
  ).join(''):'<p>No conversations match this search.</p>');
}

function renderCivilization(query){
  const archive=state.world?.civilization,timeline=$('historyTimeline');
  if(!archive){
    timeline.innerHTML='<p role="status">No shared teaching in this snapshot.</p>';
    return;
  }
  const statements=archive.statements||[];
  const byId=new Map(statements.map(entry=>[entry.eventId,entry]));
  const rows=statements.filter(entry=>!query||
    (citizenLabel(entry.actorId)+' '+entry.text).toLowerCase().includes(query)).reverse();
  timeline.innerHTML=`<section class="civilization-record">
    <span class="eyebrow">SHARED TEACHING · ${esc(dateLabel(archive.worldMinute))}</span>
    <h3>Life in CYMONIA</h3>
    ${archive.development?`<p>Personal action forecasts · ${Number(archive.development.residents)} residents · ${Number(archive.development.observedActions)} outcomes recorded</p>
      <small>Activity in this world. Controlled experiments are kept separately in the <a href="./observatory.html">Research Observatory</a>.</small>`:''}
    ${archive.returned?`<h4>The return · ${esc(dateLabel(archive.returned.minute))}</h4>
      <p>${Number(archive.returned.population)} residents were brought back to life. ${Number(archive.returned.knownCauses)} had a recorded cause of death. ${Number(archive.returned.emptyCalories)} had no calories left.</p>
      <small>Select a resident for their individual record. Final conditions alone cannot establish cause.</small>`:''}
    <p>${esc(archive.teaching)}</p>
    <small>Delivered to ${Number(archive.recipients)} residents · ${Number(archive.livingRecipients)} living recipients now</small>
    ${archive.currentTeaching!==archive.teaching?`<p>Current teaching · ${esc(archive.currentTeaching||'Withdrawn')}</p>`:''}
    ${archive.exploration?`<h3>Self-directed journeys</h3>
      <p>${Number(archive.exploration.pursuing)} with a destination · ${Number(archive.exploration.returned)} with a recorded arrival</p>
      <small>Living residents can have a new destination after an earlier arrival.</small>`:''}
    <h3>In their own words</h3>
    ${rows.length?'':`<p>${query?'No matching statements.':'No resident has published a statement yet.'}</p>`}
    </section>`+rows.map(entry=>{
      const parent=byId.get(entry.replyTo);
      return `<article class="history-entry dialogue-entry">
        <span class="history-date">${esc(dateLabel(entry.worldMinute))}</span><i class="history-node"></i>
        <div><b>${esc(citizenLabel(entry.actorId))}</b>
          ${parent?`<small>Reply to ${esc(citizenLabel(parent.actorId))} · ${esc(parent.text.slice(0,100))}</small>`:''}
          <p class="dialogue-line">${esc(entry.text)}</p>
        </div></article>`;
    }).join('');
}
function renderHistory(){const history=state.world?.history||[],q=$('historySearch').value.trim().toLowerCase(),cat=$('historyCategory').value;if(cat==='civilization'){renderCivilization(q);return;}if(cat==='dialogue'){renderDialogue(q);return;}const rows=history.filter(e=>(cat==='all'||e.category===cat)&&(!q||JSON.stringify(e).toLowerCase().includes(q)||String(citizenLabel(e.actorId)||'').toLowerCase().includes(q))).sort((a,b)=>b.worldMinute-a.worldMinute);$('historyTimeline').innerHTML=rows.length?rows.map(e=>`<article class="history-entry" data-event="${esc(e.eventId)}"><span class="history-date">${esc(e.date?.label||dateLabel(e.worldMinute))}</span><i class="history-node"></i><div><b>${esc(e.label)}</b><small>${esc(e.era||'Emergent history')} · ${esc(e.category)} · ${esc(citizenLabel(e.actorId)||'world')}</small></div></article>`).join(''):'<p>No canonical history matches this filter.</p>';}
async function showWhy(id){const p=$('whyPanel');p.hidden=false;p.innerHTML='<span class="eyebrow">WHY?</span><p>Tracing canonical causes…</p>';try{if(String(id).startsWith('observer:')){const e=(state.world.history||[]).find(x=>x.eventId===id);p.innerHTML=`<span class="eyebrow">OBSERVER CLASSIFICATION</span><h3>${esc(e?.label||'Derived historical label')}</h3><p>${esc(e?.era||'')} ${e?.confidence!=null?`· confidence ${Math.round(e.confidence*100)}%`:''}</p><p>This label is descriptive. It never mutates world state.</p>${e?.payload?`<pre>${esc(JSON.stringify(e.payload,null,2))}</pre>`:''}<small>${(e?.causes||[]).length} canonical cause(s)</small>`;return}const d=await getJSON(`/api/v2/why/${encodeURIComponent(id)}`);p.innerHTML=`<span class="eyebrow">CANONICAL CAUSAL TRACE</span><h3>${esc(d.why.event.type)}</h3><p>World minute ${d.why.event.worldMinute} · actor ${esc(citizenLabel(d.why.event.actorId))}</p><pre>${esc(JSON.stringify(d.why.event.payload,null,2))}</pre><small>${d.why.causes?.length||0} direct causal parent(s)</small>`;}catch(e){p.innerHTML=`<span class="eyebrow">WHY?</span><p>Trace unavailable: ${esc(e.message)}</p>`;}}
function worldDuration(minutes){
  const m=Math.max(0,Math.floor(Number(minutes)||0)),days=Math.floor(m/1440),hours=Math.floor((m%1440)/60);
  return `${days}d ${hours}h`;
}
function currentOwnedCitizen(){
  const id=state.myAvatar?.citizenId;
  return id?state.world?.citizens?.find(c=>c.id===id)||null:null;
}
function renderMyAvatarStatus(){
  const el=$('myAvatarStatus');if(!el)return;
  if(!state.myAvatar?.authenticated){el.textContent='SIGN IN';el.dataset.state='guest';return;}
  const c=currentOwnedCitizen();
  if(!c){el.textContent='LINKED';el.dataset.state='linked';return;}
  el.textContent=c.alive?'● ALIVE':'† DEAD';el.dataset.state=c.alive?'alive':'dead';
}
function avatarRecentEvents(c){
  const rows=[...(state.world?.recentLedger||[]),...(state.world?.history||[])].filter(e=>e?.actorId===c.id);
  const seen=new Set();
  return rows.sort((a,b)=>Number(b.worldMinute||0)-Number(a.worldMinute||0)).filter(e=>{
    const key=e.eventId||`${e.type}|${e.worldMinute}`;if(seen.has(key))return false;seen.add(key);return true;
  }).slice(0,8);
}
function renderMyAvatar(){
  const guest=$('avatarGuest'),dash=$('avatarDashboard');
  if(!guest||!dash)return;
  const linked=Boolean(state.myAvatar?.authenticated&&state.myAvatar?.citizenId);
  guest.hidden=linked;dash.hidden=!linked;renderMyAvatarStatus();
  renderGitHubCitizens();
  if(!linked)return;
  const c=currentOwnedCitizen(),actor=state.myAvatar.actor||{};
  if(!c||scenes.has(state.world)){$('avatarIdentityName').textContent=actor.displayName||actor.githubLogin||'Linked Citizen';$('avatarIdentityStatus').textContent='Synchronizing canonical Citizen…';return;}
  const img=$('avatarIdentityImage');
  if(actor.avatarUrl){img.src=actor.avatarUrl;img.hidden=false;}else img.hidden=true;
  $('avatarIdentityName').textContent=citizenLabel(c.id)||actor.displayName||actor.githubLogin||'My Citizen';
  $('avatarIdentityStatus').textContent=`${c.kind} · ${c.alive?'ALIVE':'DEAD'} · embodied ${worldDuration(worldMinute(state.world)-Number(c.birthWorldMinute||0))} ago`;
  const knowledgeCount=Array.isArray(c.knowledge)?c.knowledge.length:Number(c.knowledge?.count||0);
  const vocabularyCount=Object.keys(c.language?.lexicon||{}).length;
  const relationshipsCount=Object.keys(c.relationships||{}).length;
  const possessionsCount=(c.possessions||[]).length;
  $('avatarStats').innerHTML=`<div><b>${Math.round(c.body.health||0)}%</b><small>health</small></div><div><b>${knowledgeCount}</b><small>knowledge</small></div><div><b>${vocabularyCount}</b><small>words</small></div><div><b>${relationshipsCount}</b><small>relations</small></div>`;
  const a=c.currentAction;
  $('avatarNow').innerHTML=`<div class="avatar-current-action">${a?actionImageHTML(a.type,{className:'action-image action-image-large'}):''}<p><b>${esc(a?.type||'IDLE / THINKING')}</b> — ${esc(a?.purpose||'No public physical action recorded.')}</p></div><span class="tag">water ${Math.round(c.body.hydration||0)}%</span><span class="tag">energy ${Math.round(c.body.calories||0)}%</span><span class="tag">sleep ${Math.round(c.body.sleepPressure||0)}%</span><span class="tag">possessions ${possessionsCount}</span><p><small>Goal: ${esc(goalLabel(c.activeGoal))}</small></p>`;
  $('avatarEvolution').innerHTML=`<div class="avatar-evolution-grid"><span><b>${knowledgeCount}</b><small>concepts learned</small></span><span><b>${vocabularyCount}</b><small>coined/shared words</small></span><span><b>${relationshipsCount}</b><small>known relationships</small></span><span><b>${possessionsCount}</b><small>possessions</small></span></div>`;
  const events=avatarRecentEvents(c);
  $('avatarTimeline').innerHTML=events.length?events.map(e=>`<div class="avatar-life-row"><span>${esc(dateLabel(e.worldMinute||0))}</span><b>${esc(e.label||e.type||'Canonical event')}</b></div>`).join(''):'<p>No recent public canonical events for this Citizen yet.</p>';
}
function renderGitHubCitizens(){
  const list=$('githubCitizenList');if(!list||!state.world)return;
  const citizens=state.world.citizens.filter(c=>c.kind==='HUMAN_LINKED');
  const living=citizens.filter(c=>c.alive).length;
  $('githubCitizenCount').textContent=`${living} ${living===1?'CITIZEN':'CITIZENS'}`;
  $('githubCitizenSummary').textContent=`${living} living · ${citizens.length} embodied · blue citizens on the map`;
  list.innerHTML=citizens.length?citizens.map(c=>`<button class="github-citizen-row" data-github-citizen="${esc(c.id)}"><span class="github-citizen-marker" data-alive="${Boolean(c.alive)}" aria-hidden="true"></span><span><b>${esc(c.observerDisplayName||citizenLabel(c.id))}</b><small>${c.alive?'Alive':'Dead'} · ${esc(c.currentAction?.type?.toLowerCase()||'no current action')}${c.selfName?` · ${esc(c.selfName)}`:''}</small></span><span>${c.alive?'Locate':'Inspect'}</span></button>`).join(''):'<p>No GitHub citizens have been embodied in this world yet.</p>';
}
function locateGitHubCitizen(id){
  const citizen=state.world?.citizens.find(c=>c.id===id&&c.kind==='HUMAN_LINKED');
  if(!citizen)return;
  state.selected=id;state.renderer.setSelected(id);
  if(citizen.alive)state.renderer.locateCitizen(id);
  $('agentWindow').hidden=true;renderInspector();
}
async function refreshMyAvatar({quiet=false}={}){
  try{
    const d=await getJSON('/api/v2/avatar',{
      method:'POST',
      headers:{'content-type':'application/json'},
      body:'{}'
    });

    state.myAvatar={
      authenticated:true,
      citizenId:d.avatar?.citizenId||null,
      actor:d.actor||{}
    };

    state.renderer?.setOwnedCitizen?.(state.myAvatar.citizenId);
    renderMyAvatar();
    renderTop();

    return state.myAvatar;
  }catch(error){
    if(error.message==='401'){
      state.myAvatar=null;
      state.renderer?.setOwnedCitizen?.(null);
      renderMyAvatar();
      renderMyAvatarStatus();
      return null;
    }

    if(!quiet)toast('Avatar link unavailable');
    return null;
  }
}
function locateMyAvatar({follow=false,inspect=false}={}){
  const id=state.myAvatar?.citizenId;if(!id){toast('Sign in with GitHub first');return false;}
  const ok=state.renderer?.locateCitizen?.(id,{follow});
  if(!ok){toast(currentOwnedCitizen()?.alive===false?'Your Citizen is dead':'Avatar position unavailable');return false;}
  if(inspect){state.selected=id;state.renderer.setSelected(id);renderInspector();}
  toast(follow?'Following your Citizen':'Located your Citizen');return true;
}
const DEVELOPMENT_EVENTS={
  WORLD_APP_STARTED:'Started a program',WORLD_APP_USED:'Used a program',
  WORLD_APP_STOPPED:'Stopped a program',WORLD_APP_FAULT:'Program paused after an error',
  WORLD_PROGRAM_RAN:'Executed a one-time program',
  SOFTWARE_PROJECT_OPENED:'Opened a project',SOFTWARE_SOURCE_READ:'Studied source',
  SOFTWARE_WORLD_INSPECTED:'Inspected world state',SOFTWARE_COMMITTED:'Committed source',SOFTWARE_TEST_PASSED:'Executed a passing test',
  SOFTWARE_TOOL_SCHEDULED:'Scheduled a successor tool',SOFTWARE_TOOL_CANCELLED:'Cancelled a pending tool',
  SOFTWARE_FAILED:'Development failed',WORLD_RULE_INSTALLED:'Installed a world rule',
  WORLD_RULE_EXECUTED:'Executed a world rule',WORLD_RULE_FAULT:'World rule fault',
  WORLD_RULE_REMOVED:'Restored the original rule',SOFTWARE_TOOL_EXECUTED:'Ran a development tool',
};
function renderProgrammableAge(){
  const age=state.world?.programmableAge,out=$('programmableSummary');
  if(!age){out.innerHTML='<p>No discovery has been recorded yet.</p>';return;}
  const rule=age.installation,projects=age.projects||[],files=age.files||[],versions=age.versions||[],releases=age.releases||[],events=age.journal||[];
  const label=id=>esc(citizenLabel(id));
  const sourceButton=(path,hash)=>`<button class="tag" data-age-hash="${esc(hash)}" data-age-path="${esc(path)}">${esc(path)}</button>`;
  const effects=release=>(release.effects||[]).map(effect=>
    `<div class="age-delta"><code>${esc(effect.path)}</code> <span>${esc(String(effect.before))} → <b>${esc(String(effect.after))}</b></span></div>`).join('');
  const executions=[...releases].reverse().filter(r=>r.firstExecutionWorldMinute!=null);
  const requested=Number(new URLSearchParams(location.search).get('revision'));
  const focus=executions.find(r=>r.revision===requested)??
    (age.firstExecution?.revision===requested?age.firstExecution:null);
  const featured=focus?[focus,...executions.filter(r=>r.revision!==requested)]:executions;
  const observed=release=>{
    // A compact map omits inventory entries. Indexed paths refer to the full view.
    if(scenes.has(state.world))return '';
    const rows=[];
    for(const path of (release.changes||[]).slice(0,12)){
      let value=state.world;
      for(const key of path.split('.')){
        if(!value||typeof value!=='object'||!Object.hasOwn(value,key)){value=undefined;break;}
        value=value[key];
      }
      if(['number','string','boolean'].includes(typeof value))
        rows.push(`<div class="age-delta"><code>${esc(path)}</code><span>${esc(String(value).slice(0,80))}</span></div>`);
    }
    return rows.length?`<small>Current public values · minute ${Number(state.world.clock.worldMinute)}</small>${rows.join('')}`:'';
  };
  const recent=featured.slice(0,4).map(r=>`<article class="age-execution">
    <small>${label(r.actorId)} · ${esc(dateLabel(r.firstExecutionWorldMinute))} · revision ${Number(r.revision)}</small>
    ${r.goal?`<strong>${esc(r.goal)}</strong>`:''}
    ${r.hash?sourceButton(r.path,r.hash):''}
    ${r.effects?.length?`<small>Sampled writes · minute ${Number(r.effectMinute??r.firstExecutionWorldMinute)}</small>${effects(r)}`:
      `<small>${r.changes?.length?'Changed '+esc(r.changes.join(', ')):'No field changes on first execution'}</small>`}
    ${observed(r)}
  </article>`).join('');
  out.innerHTML=`
    <p>${label(age.discovered.actorId)} discovered programmable source · ${esc(dateLabel(age.discovered.worldMinute))}</p>
    ${recent?'<h3>What changed</h3>'+recent:''}
    ${age.singularity?.enabled?`<h3>Singularity</h3>
      <small>Residents can test and rewrite their own development tools.</small>
      ${age.singularity.pending.map(job=>`<article class="age-execution">
        <small>${label(job.actorId)} · revision ${Number(job.revision)} · eligible at minute ${Number(job.nextMinute)}</small>
        <code>${esc(job.from)} → ${esc(job.path)}</code>
      </article>`).join('')||'<p>No pending tool handoffs.</p>'}` : ''}
    <h3>Resident software</h3>
    ${(age.applications||[]).map(app=>`<article class="age-execution age-app">
      <strong>${esc(app.name)}</strong>
      <small>${label(app.actorId)} · revision ${Number(app.revision)} · ${Number(app.executions)} executions</small>
      ${sourceButton(app.path,app.hash)}
      <small>${app.fault?'Paused · '+esc(app.fault):app.intervalMinutes?'Every '+Number(app.intervalMinutes)+' world minutes':'On demand'}</small>
      <small>Last run · ${label(app.lastCaller)} · minute ${Number(app.lastExecutionWorldMinute)}</small>
      <code>Output · ${esc(app.outputPreview)}</code>
      ${effects(app)}
      ${app.changes?.length?`<small>Changed ${esc(app.changes.join(', '))}</small>`:''}
    </article>`).join('')||'<p>No resident programs running.</p>'}
    <h3>Active world rule</h3>
    ${rule?.effects?.length?`<small>Latest sampled writes · minute ${Number(rule.effectMinute)}</small>${effects(rule)}`:''}
    ${age.time&&rule?.scope==='world'?`<p>Program clock · minute ${Number(age.time.minute)+((Number(state.world.clock.worldMinute)-Number(age.time.anchor))*Number(age.time.rate))} · rate ${Number(age.time.rate)}×</p>`:''}
    ${rule?`<p><code>${esc(rule.path)}</code> · ${rule.scope==='world'?'World kernel':'Climate'} · revision ${Number(rule.revision)} · ${label(rule.actorId)}</p>
      <p>${rule.fault?esc(rule.fault):`${Number(rule.applied||0)} executions${rule.changes?.length?' · first changed '+esc(rule.changes.join(', ')):''}`}</p>`:'<p>No world rule installed.</p>'}
    ${rule?.lastChanges?.length?`<p>Last writes at minute ${Number(rule.lastExecutionWorldMinute)} · ${esc(rule.lastChanges.join(', '))}</p>`:''}
    <h3>Projects</h3>
    ${projects.length?projects.map(project=>`<p><b>${label(project.actorId)}</b> ${esc(project.goal)}${project.feedback?`<br><small>${esc(project.feedback)}</small>`:''}</p>`).join(''):'<p>No projects recorded.</p>'}
    <h3>Workspace · revision ${Number(age.revision)}</h3>
    ${files.length?files.map(file=>sourceButton(file.path,file.hash)).join(' '):'<p>No files committed.</p>'}
    <h3>Revision history</h3>
    ${versions.length?[...versions].reverse().map(v=>`<p>Revision ${Number(v.revision)} · parent ${Number(v.parent)} · ${label(v.authorId)}<br>
      ${v.changes.map(change=>change.hash?sourceButton(change.path,change.hash):`${change.restored?'Restored':'Removed'} ${esc(change.path)}`).join(' ')}</p>`).join(''):'<p>No revisions recorded.</p>'}
    <h3>World releases</h3>
    ${releases.length?[...releases].reverse().map(release=>`<p><b>${esc(DEVELOPMENT_EVENTS[release.type])}</b> · ${label(release.actorId)}
      <small>${esc(dateLabel(release.worldMinute))} · revision ${Number(release.revision)}${release.path?' · '+esc(release.path):''}</small>
      ${release.changes?.length?`<small>Changed ${esc(release.changes.join(', '))}</small>`:''}</p>`).join(''):'<p>No world releases recorded.</p>'}
    <h3>Development log</h3>
    ${events.length?[...events].reverse().map(e=>`<p><b>${label(e.actorId)}</b> · ${esc(e.type==='SOFTWARE_TEST_PASSED'&&e.preview?'Previewed a program without applying changes':DEVELOPMENT_EVENTS[e.type]||e.type)}
      ${e.sourceRevision!=null?`<small>Tool revision ${Number(e.sourceRevision)} → workspace revision ${Number(e.revision)}</small>`:''}
      ${e.report?`<small>Author report · ${esc(e.report)}</small>`:''}
      <small>${esc(dateLabel(e.worldMinute))}${e.path?' · '+esc(e.path):''}</small>${e.message?`<br><small>${esc(e.message)}</small>`:''}</p>`).join(''):'<p>No development events recorded.</p>'}`;
}
async function showProgrammableSource(path,hash){
  const panel=$('programmableSource'),output=$('programmableCode');
  panel.hidden=false;
  panel.dataset.hash=hash;
  $('programmablePath').textContent=path;
  output.textContent='Loading source…';
  panel.scrollIntoView({block:'start'});
  try{
    const {source}=await getJSON(`/api/v2/age/source/${encodeURIComponent(hash)}`);
    if(panel.dataset.hash!==hash)return;
    const pre=document.createElement('pre'),code=document.createElement('code');
    code.textContent=source;pre.append(code);output.replaceChildren(pre);
  }catch{if(panel.dataset.hash===hash)output.textContent='Source unavailable.';}
}
function renderAll(){renderTop();renderActivity();renderInspector();renderMyAvatar();if(!$('societyHistory').hidden)renderHistory();if(!$('programmableAge').hidden)renderProgrammableAge();}
function toast(text){const d=document.createElement('div');d.className='toast';d.textContent=text;$('toastLayer').append(d);setTimeout(()=>d.remove(),3200);}
async function sendIntent(){const intent=$('humanIntent').value.trim();if(!intent)return;const feedback=$('agentFeedback');feedback.textContent='Sending direction through the epistemic boundary…';try{const d=await getJSON('/api/v2/intent',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({intent})});feedback.textContent=d.ok?'Direction queued. Your avatar still decides and can fail.':'Direction rejected.';toast('Avatar direction queued');}catch(e){feedback.textContent=e.message==='401'?'Sign in with GitHub first.':`Unavailable: ${e.message}`;}}
function toggleFullscreen(){document.fullscreenElement?document.exitFullscreen?.():$('game').requestFullscreen?.();}
function closeWindows(){let closed=false;for(const id of ['societyHistory','agentWindow','programmableAge']){const el=$(id);if(el&&!el.hidden){el.hidden=true;closed=true;}}$('whyPanel').hidden=true;if(!closed&&state.selected){state.selected=null;state.renderer.setSelected(null);renderInspector();}else if(!closed&&state.renderer.follow)state.renderer.setFollow(null);}
function isTyping(el){return ['INPUT','TEXTAREA','SELECT'].includes(el?.tagName)||el?.isContentEditable;}
function openChronicle(category){
  if(category)$('historyCategory').value=category;
  $('whyPanel').hidden=true;
  $('societyHistory').hidden=false;
  renderHistory();
}
function wire(){
  $('inspectorBody').addEventListener('click',event=>{
    if(event.target.closest('[data-life-record]')){
      $('historySearch').value=citizenLabel(state.selected);
      openChronicle('civilization');
    }
  });
  $('programmableOpen').onclick=()=>{$('programmableAge').hidden=false;renderProgrammableAge();};
  $('programmableClose').onclick=()=>{$('programmableAge').hidden=true;};
  $('programmableAge').addEventListener('click',event=>{
    const button=event.target.closest('[data-age-hash]');
    if(button)void showProgrammableSource(button.dataset.agePath,button.dataset.ageHash);
  });
  const canvas=$('worldCanvas');canvas.addEventListener('worldselect',e=>{state.selected=e.detail.id;state.renderer.setSelected(state.selected);renderInspector();});canvas.addEventListener('dblclick',()=>state.renderer.center());document.addEventListener('click',e=>{const github=e.target.closest('[data-github-citizen]');if(github){locateGitHubCitizen(github.dataset.githubCitizen);return;}const c=e.target.closest('[data-citizen]');if(c){state.selected=c.dataset.citizen;state.renderer.setSelected(state.selected);renderInspector();}const h=e.target.closest('[data-event]');if(h)showWhy(h.dataset.event);const why=e.target.closest('[data-why-action]');if(why)showWhy(why.dataset.whyAction);});$('closeInspector').onclick=()=>{state.selected=null;state.renderer.setSelected(null);renderInspector();};$('toggleRail').onclick=()=>$('activityRail').classList.toggle('collapsed');$('historyOpen').onclick=()=>openChronicle();$('dialogueOpen').onclick=()=>openChronicle('dialogue');$('historyClose').onclick=()=>{$('societyHistory').hidden=true;$('whyPanel').hidden=true;};$('historySearch').oninput=renderHistory;$('historyCategory').onchange=()=>{$('whyPanel').hidden=true;renderHistory();};$('agentOpen').onclick=async()=>{$('agentWindow').hidden=false;await refreshMyAvatar({quiet:true});renderMyAvatar();};$('agentClose').onclick=()=>$('agentWindow').hidden=true;$('avatarLocate').onclick=()=>locateMyAvatar();$('avatarFollow').onclick=()=>locateMyAvatar({follow:true});$('avatarInspect').onclick=()=>locateMyAvatar({inspect:true});$('sendIntent').onclick=sendIntent;$('centerWorld').onclick=()=>state.renderer.center();$('fitPopulation').onclick=()=>{const ok=state.renderer.fitPopulation();toast(ok?'Framing all living Citizens':'No living Citizens to frame');};$('followSelected').onclick=()=>{state.renderer.setFollow(state.selected);toast(state.selected?'Following selected Citizen':'Select a Citizen first');};$('overlayKnowledge').onclick=()=>state.renderer.toggleOverlay('knowledge');$('overlayRelations').onclick=()=>state.renderer.toggleOverlay('relations');$('fullscreenWorld').onclick=toggleFullscreen;document.addEventListener('keydown',e=>{if(isTyping(e.target)){if(e.key==='Escape')e.target.blur();return}const k=e.key.toLowerCase();if(['arrowup','arrowdown','arrowleft','arrowright','w','a','s','d'].includes(k)){state.keys.add(k);e.preventDefault();}if(k==='f'){toggleFullscreen();e.preventDefault();}else if(k==='escape')closeWindows();else if(k==='h'){$('societyHistory').hidden=!$('societyHistory').hidden;if(!$('societyHistory').hidden)renderHistory();}else if(k==='c')state.renderer.center();else if(k==='v'){state.renderer.fitPopulation();e.preventDefault();}else if(k==='+'||k==='=')state.renderer.zoomBy(1.12);else if(k==='-')state.renderer.zoomBy(.89);});document.addEventListener('keyup',e=>state.keys.delete(e.key.toLowerCase()));window.addEventListener('blur',()=>state.keys.clear());}
function frame(now){const dt=Math.min(.05,(now-state.lastFrame)/1000||.016);state.lastFrame=now;const speed=260*dt;if(state.keys.has('w')||state.keys.has('arrowup'))state.renderer.panBy(0,speed);if(state.keys.has('s')||state.keys.has('arrowdown'))state.renderer.panBy(0,-speed);if(state.keys.has('a')||state.keys.has('arrowleft'))state.renderer.panBy(speed,0);if(state.keys.has('d')||state.keys.has('arrowright'))state.renderer.panBy(-speed,0);state.renderer.draw();if(now-state.lastHud>300){state.lastHud=now;renderTop();if(!$('inspector').hidden)renderInspector();}requestAnimationFrame(frame);}
function installTestHooks(){window.render_game_to_text=()=>{if(!state.world)return JSON.stringify({status:'loading'});const w=state.world;return JSON.stringify({mode:state.mode,worldMinute:worldMinute(w),selectedId:state.selected,citizens:w.citizens.filter(c=>c.alive).map(c=>{const p=citizenPosition(c,w);return{id:c.id,x:Number(p.x.toFixed(3)),y:Number(p.y.toFixed(3)),action:c.currentAction?.type||null};}),structures:(w.buildings||[]).length,projects:(w.projects||[]).filter(p=>p.status==='construction').length});};}
async function boot(){
  state.renderer=new SovereignRenderer($('worldCanvas'),$('miniMap'));
  dialogueSnapshot=readDialogueCache();
  wire();
  const view=new URLSearchParams(location.search).get('view');
  if(view==='civilization')openChronicle('civilization');
  if(view==='conversations')openChronicle('dialogue');
  if(view==='code')$('programmableOpen').click();
  installTestHooks();

  // Rendering must never depend on network availability.
  requestAnimationFrame(frame);

  // Account linking may wait for a write. Visitors can see the public world
  // immediately and the ownership marker is applied as soon as both arrive.
  const avatar=refreshMyAvatar({quiet:true});
  const validators=new WeakMap();
  let first=true;

  state.connection=new ObserverConnection({
    fetchState:async({signal})=>{
      if(first){
        first=false;
        try{
          const response=await fetch('/api/v2/scene',{signal,priority:'high'});
          if(response.ok){
            const {projection,world}=await response.json();
            if(projection==='scene')scenes.add(world);
            else if(response.headers.has('etag'))validators.set(world,response.headers.get('etag'));
            return world;
          }
        }catch(error){if(signal.aborted)throw error;}
      }
      const previous=state.connection.lastCanonical;
      const tag=previous&&validators.get(previous);
      const response=await fetch('/api/v2/state',{signal,priority:'high',
        headers:tag?{'If-None-Match':tag}:{}});
      if(response.status===304&&tag)return previous;
      if(!response.ok)throw new Error(String(response.status));
      const {world}=await response.json();
      const nextTag=response.headers.get('etag');
      if(nextTag&&world&&typeof world==='object')validators.set(world,nextTag);
      return world;
    },
    loadReplay:async()=>{
      const d=await getJSON('data/sovereign-genesis.json');
      const replay=structuredClone(d.world||d);

      // Replay is a frozen canonical snapshot, not a fake live world.
      if(replay?.clock){
        replay.clock.realEpochMs=null;
      }

      return replay;
    },
    createSocket:null,
    onWorld:acceptWorld,
    onMode:setConnectionMode,
    onError:()=>{},
    pollMs:10000
  });

  await state.connection.start();
  // Upgrade immediately, preserving selection, camera and the monotonic
  // clock guard. A failed upgrade leaves the confirmed map available.
  if(scenes.has(state.connection.lastCanonical)){
    await state.connection.refreshNow();
    if(!scenes.has(state.world)&&state.mode===CONNECTION.LIVE)setConnectionMode(state.mode);
  }
  const linked=await avatar;
  if(linked?.citizenId&&state.connection.lastCanonical&&!currentOwnedCitizen())
    await state.connection.refreshNow();
}
boot().catch(error=>{setConnectionMode(CONNECTION.RECONNECTING);$('worldLoader').querySelector('span').textContent=`World link unavailable: ${error.message}`;});
