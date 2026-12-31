import {lifeContext,expressPerspective} from '../../world/civilization.js';
import {executeGuest,guestPath} from './guest-javascript.js';
import {hash32} from '../../world/rng.js';
import {renewNaturalResources} from '../../world/environment.js';
import {applyWorldEdits,normalizeSourceReads,normalizeWorldReads,normalizeWorldResult,readWorldPages,worldCollectionLengths} from '../../world/world-kernel.js';
import {
  WORKSPACE_FILE_LIMIT,filesAtRevision,discoverProgramming,singularityStatus,recordDevelopment,recordWorldRelease,updateDevelopmentGoal,validateRealmResult,worldFile,writeWorldFiles,
} from '../../world/programmable-age.js';

const FEEDBACK_LIMIT=600;
const TOOL_INTERVAL=24;
const TRIAL_BYTES=4096;
const encodedBytes=value=>new TextEncoder().encode(JSON.stringify(value)).length;

function frameInput(world,from,to){
  return {
    environment:world.environment,realm:world.programmableAge.realm,
    frame:{from,to,delta:to-from,seed:world.seed},
    resources:world.resourceDeposits.map(({id,type,quantity,position})=>({id,type,quantity,position})),
  };
}

function feedback(project,value){
  project.feedback=String(value).slice(0,FEEDBACK_LIMIT);
}

function inspection(world,reads){
  const views=readWorldPages(world,reads);
  if(JSON.stringify(views).length>4096)throw new Error('Narrow the inspection using start and limit');
  return views;
}

function researchContext(world,project){
  if(!project.inspection)return {};
  // The chosen page can grow or disappear after a deployment.
  try{return {views:inspection(world,project.inspection)};}
  catch{return {inspectionError:'Inspection unavailable. Choose a smaller or different window.'};}
}

// Receipts describe actual writes. Avoid copying object graphs, source text or
// private memories into public history, even when a whole collection changes.
function sample(world,path){
  let value=world;
  for(const key of path){
    if(value===null||typeof value!=='object'||!Object.hasOwn(value,key))return 'absent';
    value=value[key];
  }
  if(typeof value==='number'||typeof value==='boolean'||value===null)return value;
  if(path.length===3&&path[0]==='resourceDeposits'&&path[2]==='type'&&typeof value==='string')
    return value.slice(0,64);
  return Array.isArray(value)?'array ('+value.length+')':typeof value;
}

function trackEffects(world,edits){
  const paths=edits.slice(0,8).map(edit=>edit.path);
  const before=paths.map(path=>sample(world,path));
  return ()=>paths.map((path,i)=>({path:path.join('.').slice(0,160),before:before[i],after:sample(world,path)}))
    .filter(item=>item.before!==item.after);
}

const BODY_START="import {withWorld} from '/source/world/live-draft.js';\n"+
  'export function stepWorld(input) {\n'+
  '  return withWorld(input, ({world,self,index,frame,views,realm,sources,revision,console})=>{\n';
const APP_START="import {withApplication} from '/source/world/live-draft.js';\n"+
  'export function stepWorld(context) {\n'+
  '  return withApplication(context, ({world,self,index,frame,views,realm,sources,revision,console,input,state,outputs,scheduled})=>{\n';
const BODY_END='\n  });\n}';

function sharedCode(age){
  // Only surface references with observed effects. Drafts remain readable.
  const examples=[],seen=new Set();
  for(let i=(age?.versions.length??0)-1;i>=0&&examples.length<2;i--){
    const v=age.versions[i];
    if(seen.has(v.authorId))continue;
    const file=v.changes.find(c=>c.hash&&age.files[c.path]===c.hash);
    if(!file)continue;
    const release=age.releases?.findLast(r=>r.revision===v.revision&&r.path===file.path);
    if(!release||release.fault||(!release.changes?.length&&release.type!=='WORLD_APP_STARTED'))continue;
    seen.add(v.authorId);
    const module=age.sources[file.hash];
    const prefix=module.startsWith(APP_START)?APP_START:BODY_START;
    const wrapped=module.startsWith(prefix)&&module.endsWith(BODY_END);
    const authored=wrapped?module.slice(prefix.length,-BODY_END.length):module;
    examples.push({component:release.component,author:v.authorId,path:file.path,revision:v.revision,format:wrapped?'body':'source',
      source:authored.slice(0,700),changes:release.changes.slice(0,10),
      effects:release.effects?.slice(0,4)});
  }
  return examples;
}

function rootNames(world){
  // Include recent extensions beyond the first page. Larger directories
  // remain fully navigable through inspect with an empty path and start.
  const names=[];
  let start=0;
  do{
    const page=readWorldPages(world,[{path:[],start,limit:24}])[0];
    for(const entry of page.entries)names.push(entry.key);
    start=page.next;
  }while(start!==null&&start<96);
  return names;
}

// Show structure, without volunteering the contents of strangers' records.
// The starting point changes with the reader and time, including extensions.
function worldSchemas(world,keys,actorId){
  const schemas=[];
  const offset=hash32(actorId+'|'+world.clock.worldMinute)%keys.length;
  for(let i=0;i<keys.length&&schemas.length<3;i++){
    const key=keys[(i+offset)%keys.length],value=world[key];
    if(!value||typeof value!=='object')continue;
    const path=[key];
    if(Array.isArray(value)){
      if(!value.length)continue;
      path.push((offset+i)%value.length);
    }
    const page=readWorldPages(world,[{path,start:0,limit:8}])[0];
    if(page.entries?.length)schemas.push({path,fields:page.entries.map(e=>e.key)});
  }
  return schemas;
}

// A small, fresh projection for direct JS assignment. All other paths
// remain available through pages. Never send complete citizen records.
function localState(world,actorId){
  const index=world.citizens.findIndex(c=>c.id===actorId);
  const local={citizens:[],environment:{},resourceDeposits:[],livingWorld:{waterworks:structuredClone(world.livingWorld?.waterworks||[])}};
  const numbers=(path)=>Object.fromEntries(readWorldPages(world,[{path,start:0,limit:24}])[0]
    .entries?.filter(e=>typeof e.value==='number').map(e=>[e.key,e.value])??[]);
  if(index>=0){
    // Include the resident's own numerical fields, including new ones
    // written by their programs, without copying private records or IDs.
    const path=['citizens',index],scalars=[];
    let start=0;
    do{
      const page=readWorldPages(world,[{path,start,limit:24}])[0];
      for(const field of page.entries)if(Number.isFinite(field.value))scalars.push([field.key,field.value]);
      start=page.next;
    }while(start!==null&&start<96);
    local.citizens[index]={...Object.fromEntries(scalars),id:actorId};
    for(const key of ['body','psychology','position','skills'])
      local.citizens[index][key]=numbers(['citizens',index,key]);
  }
  local.environment=numbers(['environment']);
  local.environment.naturalReservoirs={waterKg:Number(world.environment?.naturalReservoirs?.waterKg)||0};
  for(const [i,d] of world.resourceDeposits.slice(0,12).entries()){
    local.resourceDeposits.push({type:typeof d.type==='string'?d.type.slice(0,64):null,
      quantity:typeof d.quantity==='number'?d.quantity:null,position:numbers(['resourceDeposits',i,'position'])});
  }
  return {index,local,lengths:worldCollectionLengths(world)};
}

function worldInput(world,from,to,reads,sourceFiles,sourceReads=[],actorId){
  const time=world.programmableAge.time;
  const minute=time?time.minute+(from-time.anchor)*time.rate:from;
  const delta=(to-from)*(time?.rate??1);
  if(!Number.isFinite((minute+delta)*60000))throw new Error('Simulation clock overflow');
  return {
    ...(actorId?localState(world,actorId):{}),
    frame:{from:minute,to:minute+delta,delta,rate:time?.rate??1,seed:world.seed},
    realm:world.programmableAge.realm,
    revision:world.programmableAge.revision,
    sources:sourceReads.map(({path,start})=>{
      const source=worldFile(world.programmableAge,sourceFiles,path);
      if(typeof source!=='string')return {path,start,missing:true};
      const text=source.slice(start,start+4096);
      return {path,start,text,next:start+text.length<source.length?start+text.length:null};
    }),
    views:readWorldPages(world,reads),
  };
}

export function createProgrammableHost(machine,sourceFiles,sourceRevision,{dispatch=null,dispatchTimeoutMs=2500}={}){
  let dispatchBlockedUntil=0;
  // Transport aborts are best effort. Never retain the canonical writer on
  // an unresolved service-binding promise or its response-body decode.
  async function boundedDispatch(invocation){
    const unavailable=message=>Object.assign(new Error(message),{transient:true});
    if(Date.now()<dispatchBlockedUntil)throw unavailable('Programmable executor deadline backoff');
    let timer;
    try{
      return await Promise.race([Promise.resolve().then(()=>dispatch(invocation)),new Promise((_,reject)=>{
        timer=setTimeout(()=>{dispatchBlockedUntil=Date.now()+15000;reject(unavailable('Programmable executor response deadline'));},dispatchTimeoutMs);
      })]);
    }finally{clearTimeout(timer);}
  }
  function run(world,path,entry,input,files,mount=sourceFiles,imports=null){
    const age=world.programmableAge,minute=entry==='stepWorld'?input.frame.from:world.clock.worldMinute;
    const seed=hash32(`${world.seed}|${minute}|${path}`);
    if(dispatch)return boundedDispatch({
      path,entry,input,seed,minute,
      files:Object.fromEntries(Object.entries(files).map(([name,hash])=>[name,hash===null?null:age.sources[hash]])),
      sourceRevision:mount===sourceFiles?sourceRevision:null,
      mount:mount===sourceFiles?null:mount,
      knownImports:Object.keys(imports||{}),
    }).then(({value,imports:discovered})=>{
      if(imports&&discovered)Object.assign(imports,discovered);
      return value;
    });
    return executeGuest(machine,{path,entry,input,minute,seed,readFile:name=>{
      const source=worldFile(age,mount,name,files);
      if(imports&&!Object.hasOwn(files,name)&&Object.hasOwn(mount,name))imports[name]=source;
      return source;
    }});
  }

  function discover(world,actor){
    return discoverProgramming(world,actor,sourceRevision);
  }

  function context(world,actor,{deliberating=false}={}){
    const age=world.programmableAge,project=age?.projects[actor.id];
    const {index,local,lengths}=localState(world,actor.id);
    const availableWorldKeys=rootNames(world);
    const previous=age?.releases?.findLast(r=>r.actorId===actor.id&&r.firstExecutionWorldMinute!=null);
    const lastAttempt=world.runtime?.developmentAttempts?.find(item=>item.actorId===actor.id);
    const ownDrafts=[];
    for(let i=(age?.versions.length??0)-1;i>=0&&ownDrafts.length<3;i--){
      const version=age.versions[i];if(version.authorId!==actor.id)continue;
      for(const file of version.changes){
        if(!file.hash||age.files[file.path]!==file.hash||ownDrafts.some(d=>d.path===file.path))continue;
        ownDrafts.push({path:file.path,revision:version.revision,executed:Boolean(age.releases?.some(r=>r.path===file.path&&r.revision===version.revision&&r.firstExecutionWorldMinute!=null&&!r.fault))});
        if(ownDrafts.length===3)break;
      }
    }
    const slots=Object.values(age?.files||{});
    const waterSources=world.resourceDeposits.filter(d=>d.type==='water'&&d.quantity>0).slice(0,16)
      .map(d=>({id:d.id,position:d.position,quantity:d.quantity}));
    const facts=(actor.plans||[]).slice(-5).map(plan=>({status:plan.status,activity:plan.affordanceFamily,
      actions:plan.actions?.slice(-5).map(action=>action.type)}));
    return {
      life:lifeContext(world,actor),
      singularity:world.runtime?.singularityEnabled?{enabled:true,
        pending:singularityStatus(world).pending.find(item=>item.actorId===actor.id),
        tools:age?.journal.filter(e=>e.type==='SOFTWARE_TOOL_EXECUTED').slice(-5)
          .map(({path,revision,actorId,report})=>({path,revision,actorId,report}))}:undefined,
      actor:{id:actor.id,index,
        developmentNotes:typeof actor.cognition?.developmentNotes==='string'?actor.cognition.developmentNotes.slice(0,1200):undefined,
        body:{hydration:actor.body.hydration,calories:actor.body.calories,health:actor.body.health},
        position:{x:actor.position.x,y:actor.position.y},curiosity:actor.psychology.curiosity,
        psychology:local.citizens[index]?.psychology,skills:local.citizens[index]?.skills,
        recentWork:facts},
      lastExecution:previous?{minute:previous.firstExecutionWorldMinute,revision:previous.revision,
        changes:previous.changes?.slice(0,10),effects:previous.effects?.slice(0,8)}:undefined,
      currentWorld:deliberating?{lengths,schemas:worldSchemas(world,availableWorldKeys,actor.id)}:
        {lengths,environment:local.environment,resourceDeposits:local.resourceDeposits},
      sharedCode:sharedCode(age),ownDrafts,waterSources,
      workspaceCapacity:{activeFiles:slots.filter(hash=>hash!==null).length,slotsUsed:slots.length,fileLimit:WORKSPACE_FILE_LIMIT},
      applications:(age?.applications||[]).slice(-12).map(({path,name,revision,intervalMinutes,output,fault})=>
        ({path,name,revision,intervalMinutes,output:JSON.stringify(output).slice(0,160),fault:fault?.slice(0,160)})),
      applicationPaths:(age?.applications||[]).map(app=>app.path),
      availableWorldKeys,
      revision:age?.revision??0,sourceRevision,minute:world.clock.worldMinute,
      discovered:Boolean(age),
      ...(lastAttempt?{lastAttempt}:{}),
      project:project?{goal:project.goal,feedback:project.feedback,
        ...researchContext(world,project),files:project.opened.map(({path,start,column=0})=>{
        const lines=worldFile(age,sourceFiles,path)?.split('\n')||[];
        const text=lines.slice(start-1,start+17).join('\n').slice(column,column+3000);
        const endLine=start+text.split('\n').length-1;
        const endColumn=text.includes('\n')?text.length-1-text.lastIndexOf('\n'):column+text.length;
        const next=endColumn<lines[endLine-1]?.length?{start:endLine,column:endColumn}:
          endLine<lines.length?{start:endLine+1,column:0}:null;
        return {path,start,column,lineCount:lines.length,text,next};
      })}:null,
      installation:age?.installation?{path:age.installation.path,revision:age.installation.revision,
        applied:age.installation.applied,
        changes:(age.installation.lastChanges??age.installation.changes??[]).slice(0,12).map(path=>path.slice(0,160)),
        scope:age.installation.scope||'environment',fault:age.installation.fault||null}:null,
      projects:Object.values(age?.projects||{}).slice(-8).map(({actorId,goal})=>({actorId,goal})),
      workspace:Object.keys(age?.files||{}).filter(path=>age.files[path]!==null),
      sourceTree:Object.keys(sourceFiles).filter(path=>age?.files[path]!==null),
      removedModules:Object.keys(age?.files||{}).filter(path=>age.files[path]===null),
    };
  }

  // The writer serializes application calls. No state or output is committed
  // until the guest result, world transaction and storage budget all pass.
  async function invoke(world,actor,app,previous,{start=false,scheduled=false,preview=false,input=null}={}){
    const age=world.programmableAge,revision=age.revision,at=world.clock.worldMinute;
    const frame=worldInput(world,start?at:app.lastExecutionWorldMinute,at,app.reads,sourceFiles,app.sourceReads,actor.id);
    const outputs=Object.fromEntries(app.links.map(path=>[path,age.applications?.find(a=>a.path===path)?.output??null]));
    const value=await run(world,app.path,'stepWorld',{...frame,input,state:app.state,outputs,scheduled},
      filesAtRevision(age,app.revision));
    if(age.revision!==revision||age.applications?.find(a=>a.path===app.path)!==previous)
      throw new Error('Application or workspace changed during execution');
    const result=normalizeWorldResult(value);
    if(!result.baseline||result.time!==undefined||result.software||!result.realm?.state||
      typeof result.realm.state!=='object'||Array.isArray(result.realm.state))
      throw new Error('Applications return {baseline:true,edits,realm:{state,output}}. Use publish for kernel controls.');
    const changes=applyWorldEdits(world,result.edits,{preview:true});
    const next={...app,state:result.realm.state,output:result.realm.output??null,
      reads:result.reads??app.reads,sourceReads:result.sourceReads??app.sourceReads,
      executions:app.executions+1,lastCaller:actor.id,lastExecutionWorldMinute:at,
      nextMinute:app.intervalMinutes?(start||scheduled?at+app.intervalMinutes:app.nextMinute):null,
      changes:changes.slice(0,12),effects:[],fault:null};
    const applications=(age.applications||[]).filter(a=>a!==previous);
    applications.push(next);
    if(new TextEncoder().encode(JSON.stringify(applications)).length>1024*1024)
      throw new Error('Application data exceeds the shared checkpoint budget');
    const {path,hash,name}=app;
    if(preview){
      recordDevelopment(world,actor,'SOFTWARE_TEST_PASSED',{path,revision,component:'application',preview:true});
      return {ok:true,output:next.output,changes:next.changes};
    }
    const observe=trackEffects(world,result.edits);
    let release;
    if(start){
      release=recordWorldRelease(world,actor,'WORLD_APP_STARTED',{path,hash,name,revision,component:'application',
        goal:age.projects[actor.id].goal,changes,firstExecutionWorldMinute:at,previousRevision:previous?.revision??null});
    }else if(!scheduled){
      recordDevelopment(world,actor,'WORLD_APP_USED',{path,revision:app.revision,changes:next.changes});
    }
    applyWorldEdits(world,result.edits);
    next.effects=observe();
    if(release)release.effects=next.effects;
    age.applications=applications;
    const diagnostic=typeof value.diagnostic==='string'?value.diagnostic.slice(0,120):'';
    return 'Ran '+path+' · '+JSON.stringify(next.output).slice(0,360)+' '+diagnostic;
  }

  // Hand off work across clock pulses, never by recursive host calls.
  // Source stays in the versioned workspace. A pending job stores only a
  // reference, read requests and a bounded input chosen by its author.
  function scheduleTool(world,actor,from,next){
    const age=world.programmableAge,path=guestPath(next.path);
    if(!age.files[path])throw new Error('Choose a committed successor tool');
    const task={actorId:actor.id,from,path,revision:age.revision,hash:age.files[path],
      nextMinute:world.clock.worldMinute+TOOL_INTERVAL,input:next.input??null,
      reads:normalizeWorldReads(next.reads),sourceReads:normalizeSourceReads(next.sourceReads)};
    if(next.trial){
      const target=guestPath(next.trial.path);
      if(!age.files[target])throw new Error('Choose a committed trial candidate');
      task.trial={path:target,hash:age.files[target],input:next.trial.input??null,
        reads:normalizeWorldReads(next.trial.reads),sourceReads:normalizeSourceReads(next.trial.sourceReads)};
    }
    const queue=(age.toolQueue??[]).filter(job=>job.actorId!==actor.id);
    queue.push(task);
    // Reserve room for evaluation before scheduling. Trials replace their
    // request with the result, including after a checkpoint wake.
    const reserved=queue.reduce((n,job)=>n+(job.trial?TRIAL_BYTES+32:0),0);
    if(encodedBytes(task)+(task.trial?TRIAL_BYTES+32:0)>16384||encodedBytes(queue)+reserved>256*1024)
      throw new Error('Reduce pending tool data to fit checkpoint storage');
    age.toolQueue=queue;
    recordDevelopment(world,actor,'SOFTWARE_TOOL_SCHEDULED',{path,from,revision:task.revision,nextMinute:task.nextMinute});
  }

  async function continueTool(world,index){
    const age=world.programmableAge,[task]=age.toolQueue.splice(index,1);
    const actor=world.citizens.find(c=>c.id===task.actorId&&c.alive);
    if(!actor||age.files[task.path]!==task.hash||(task.trial&&age.files[task.trial.path]!==task.trial.hash)){
      const message=actor?'Tool source changed. Review it before continuing.':'The author is unavailable';
      if(age.projects[task.actorId])feedback(age.projects[task.actorId],message);
      recordDevelopment(world,{id:task.actorId},'SOFTWARE_FAILED',{action:'tool',path:task.path,message});
      return;
    }
    if(task.trial){
      // Evaluate a proposed application on one pulse. Deliver its actual
      // output or error to the successor on a later pulse. Never commit it.
      const candidate=task.trial;
      const app={...candidate,actorId:actor.id,revision:task.revision,state:{},executions:0,links:[],intervalMinutes:0};
      const previous=age.applications?.find(a=>a.path===candidate.path);
      try{
        const result=await invoke(world,actor,app,previous,{start:true,preview:true,input:candidate.input});
        if(encodedBytes(result)>TRIAL_BYTES)throw new Error('Return a smaller trial result');
        task.evaluation=result;
      }catch(error){
        if(!error.transient){
          task.evaluation={ok:false,error:String(error.message).slice(0,FEEDBACK_LIMIT)};
          recordDevelopment(world,actor,'SOFTWARE_FAILED',{action:'trial',path:candidate.path,message:task.evaluation.error});
        }
      }
      if(task.evaluation)delete task.trial;
      task.nextMinute=world.clock.worldMinute+TOOL_INTERVAL;
      age.toolQueue.push(task);
      return;
    }
    await turn(world,actor,{action:'tool',revision:age.revision,path:task.path,input:task.input,
      chain:true,reads:task.reads,sourceReads:task.sourceReads},task);
  }

  async function pulseApplication(world){
    const age=world.programmableAge,at=world.clock.worldMinute;
    // Rotate successful calls to the tail. Coalesce missed intervals after
    // downtime so application load cannot multiply the clock catch-up loop.
    const app=age?.applications?.find(a=>!a.fault&&a.nextMinute!=null&&a.nextMinute<=at);
    const index=world.runtime?.singularityEnabled?age?.toolQueue?.findIndex(job=>job.nextMinute<=at)??-1:-1;
    if(index>=0&&(!app||!age.yieldToApplication)){
      age.yieldToApplication=true;
      return continueTool(world,index);
    }
    if(!app)return;
    if(age.yieldToApplication)delete age.yieldToApplication;
    const actor={id:app.actorId};
    try{await invoke(world,actor,app,app,{scheduled:true});}
    catch(error){
      if(!age.applications.includes(app))return;
      if(error.transient){app.nextMinute=at+app.intervalMinutes;return;}
      app.fault=String(error.message).slice(0,FEEDBACK_LIMIT);
      if(age.projects[actor.id])feedback(age.projects[actor.id],app.fault);
      recordDevelopment(world,actor,'WORLD_APP_FAULT',{path:app.path,revision:app.revision,message:app.fault});
    }
  }

  async function turn(world,actor,decision,continuation=null){
    if(!decision)return false;
    // Keep correction hints outside the public journal until a source read
    // actually succeeds. Retain at most one bounded hint per living author.
    if(!continuation&&world.runtime?.developmentAttempts){
      const living=new Set(world.citizens.filter(c=>c.alive).map(c=>c.id));
      world.runtime.developmentAttempts=world.runtime.developmentAttempts.filter(
        item=>item.actorId!==actor.id&&living.has(item.actorId));
    }
    const expressed=continuation?false:expressPerspective(world,actor,decision);
    if(decision.action==='pass'||decision.action==='reflect')return expressed;
    const retry=feedback=>{
      world.runtime??={};
      (world.runtime.developmentAttempts??=[]).push({
        actorId:actor.id,feedback,
        path:typeof decision.path==='string'?decision.path.slice(0,160):null,
        goal:typeof decision.goal==='string'?decision.goal.slice(0,220):null,
      });
      return expressed;
    };
    if(!world.programmableAge){
      if(decision.action!=='read')return retry('To begin, choose read with a path from sourceTree and your own goal, or pass.');
      if(typeof decision.goal!=='string'||!decision.goal.trim())return retry('Include a non-empty goal describing your intention in the read request.');
      let firstPath;
      try{firstPath=guestPath(decision.path);}catch{return retry('Choose an exact file path from sourceTree.');}
      if(!Object.hasOwn(sourceFiles,firstPath))return retry('File missing. Choose an exact file path from sourceTree.');
      discover(world,actor);
    }
    const age=world.programmableAge;
    if(decision.action==='cancelTool'){
      const index=age.toolQueue?.findIndex(item=>item.actorId===actor.id)??-1;
      if(index<0)return expressed;
      const [job]=age.toolQueue.splice(index,1);
      recordDevelopment(world,actor,'SOFTWARE_TOOL_CANCELLED',{path:job.path,revision:job.revision});
      return true;
    }
    // Calling public software does not require opening a development project.
    const project=updateDevelopmentGoal(world,actor,decision.goal)??(['use','stop'].includes(decision.action)?{}:null);
    if(!project)return retry('Include your own goal to begin a project, or pass.');
    project.worldMinute=world.clock.worldMinute;
    let path;
    try{
      const action=decision.action==='execute'&&typeof decision.body==='string'?'run':decision.action;
      switch(action){
        case 'inspect': {
          const reads=normalizeWorldReads(decision.reads??[{path:[]}]);
          // Keep the request, never copies of mutable world data. Refresh on
          // the next development turn through the same guest privacy filter.
          inspection(world,reads);
          project.inspection=reads;
          feedback(project,'World inspection available in project.views');
          recordDevelopment(world,actor,'SOFTWARE_WORLD_INSPECTED',{paths:reads.map(item=>item.path)});
          break;
        }
        case 'read': {
          path=guestPath(decision.path);
          const source=worldFile(age,sourceFiles,path);
          if(typeof source!=='string')throw new Error('World file does not exist');
          const lines=source.split('\n');
          let start=Number.isSafeInteger(decision.start)?Math.max(1,decision.start):1;
          let column=decision.column??0;
          if(typeof decision.find==='string'&&decision.find){
            const line=lines.findIndex((text,i)=>i>=start-1&&text.includes(decision.find));
            if(line===-1)throw new Error('Text not found in this module');
            start=line+1;
            column=Math.max(0,lines[line].indexOf(decision.find)-160);
          }
          if(!Number.isSafeInteger(column)||column<0||start>lines.length||column>lines[start-1].length)
            throw new Error('Source position outside the file');
          project.opened=[...project.opened.filter(item=>item.path!==path),{path,start,column}].slice(-2);
          feedback(project,`Opened ${path} at line ${start}`);
          recordDevelopment(world,actor,'SOFTWARE_SOURCE_READ',{path,start,column});
          break;
        }
        case 'trial':
        case 'start':
        case 'use':
        case 'stop': {
          path=guestPath(decision.path);
          if(decision.revision!==age.revision)throw new Error('Use the current revision');
          const previous=age.applications?.find(a=>a.path===path);
          if((action==='use'||action==='stop')&&!previous)throw new Error('Choose a running application');
          if(action==='stop'){
            recordWorldRelease(world,actor,'WORLD_APP_STOPPED',{component:'application',path,
              revision:age.revision,previousRevision:previous.revision});
            age.applications=age.applications.filter(a=>a!==previous);
            feedback(project,'Stopped '+path);
            break;
          }
          if(action==='use'&&previous.fault)throw new Error('Restart this program with start after repair');
          const intervalMinutes=decision.intervalMinutes??previous?.intervalMinutes??0;
          if(!Number.isSafeInteger(intervalMinutes)||intervalMinutes<0||!Number.isSafeInteger(world.clock.worldMinute+intervalMinutes))
            throw new Error('Use a whole intervalMinutes, zero for on demand');
          const links=decision.links??previous?.links??[];
          if(!Array.isArray(links)||links.some(path=>typeof path!=='string'))throw new Error('Provide an array of linked paths');
          const app=action==='use'?previous:{
            path,hash:age.files[path],revision:age.revision,actorId:actor.id,intervalMinutes,
            name:(typeof decision.name==='string'&&decision.name.trim().slice(0,100))||previous?.name||path,
            links:[...new Set(links.map(link=>guestPath(link)))],reads:normalizeWorldReads(decision.reads??previous?.reads),
            sourceReads:normalizeSourceReads(decision.sourceReads??previous?.sourceReads),
            executions:0,state:previous?.state??{},
          };
          if(!app.hash)throw new Error('Choose a committed module');
          const outcome=await invoke(world,actor,app,previous,{start:action!=='use',preview:action==='trial',input:decision.input});
          feedback(project,action==='trial'?'Preview '+path+' · '+JSON.stringify(outcome.output).slice(0,320)+
            ' · would change '+(outcome.changes.join(', ')||'no fields'):outcome);
          break;
        }
        case 'probe':
        case 'create':
        case 'run':
        case 'publish': {
          path=decision.path;
          const application=action==='create'||action==='probe';
          if(path==null&&application){
            let number=age.revision;
            do{path='/workspace/app-'+(++number)+'.js';}
            while(age.files[path]||age.applications?.some(app=>app.path===path));
          }
          path??='/workspace/author-'+hash32(actor.id).toString(16)+'.js';
          if(typeof decision.body!=='string'&&typeof decision.source!=='string')
            throw new Error('Provide a JavaScript function body or full module source');
          // An author may paste a complete exported module into the body
          // field. Compile it verbatim instead of nesting two exports.
          const source=typeof decision.source==='string'?decision.source:
            /^\s*export\s+(?:async\s+)?function\s+stepWorld\b/.test(decision.body)?decision.body:
            (application?APP_START:BODY_START)+decision.body+BODY_END;
          const version=await writeWorldFiles(world,actor,decision.revision,[{path,source}],'editor',sourceFiles);
          project.opened=[{path,start:1,column:0}];
          if(application)return turn(world,actor,{action:action==='probe'?'trial':'start',revision:version.revision,path,
            name:decision.name,intervalMinutes:decision.intervalMinutes,links:decision.links,
            input:decision.input,reads:decision.reads,sourceReads:decision.sourceReads});
          return turn(world,actor,{action:action==='run'?'execute':'install',scope:'world',
            revision:version.revision,path,reads:decision.reads,sourceReads:decision.sourceReads});
        }
        case 'edit': {
          const version=await writeWorldFiles(world,actor,decision.revision,decision.edits,'editor',sourceFiles);
          feedback(project,`Saved workspace revision ${version.revision}`);
          if(decision.install)return turn(world,actor,{action:'install',scope:'world',revision:version.revision,
            path:decision.install.path,reads:decision.install.reads,sourceReads:decision.install.sourceReads});
          break;
        }
        case 'execute':
        case 'test':
        case 'install': {
          path=guestPath(decision.path);
          if(decision.revision!==age.revision)throw new Error('Test the current workspace revision');
          if(!age.files[path])throw new Error('Choose a committed module');
          const module=age.sources[age.files[path]];
          const scope=decision.scope??(/\bfunction\s+step\s*\(/.test(module)&&!module.includes('stepWorld')?'environment':'world');
          if(!['world','environment'].includes(scope))throw new Error('Choose world or environment scope');
          const from=world.clock.worldMinute,to=from+1;
          const reads=scope==='world'?normalizeWorldReads(decision.reads??[{path:[]}]):undefined;
          const sourceReads=scope==='world'?normalizeSourceReads(decision.sourceReads):undefined;
          const input=scope==='world'?worldInput(world,from,to,reads,sourceFiles,sourceReads,actor.id):frameInput(world,from,to);
          const sourceImports={},installedFiles=age.files,revision=age.revision;
          const value=await run(world,path,scope==='world'?'stepWorld':'step',input,installedFiles,sourceFiles,sourceImports);
          if(age.revision!==revision)throw new Error('Workspace changed during the test');
          const diagnostic=typeof value?.diagnostic==='string'&&value.diagnostic?' · '+value.diagnostic.slice(0,320):'';
          const result=scope==='world'?normalizeWorldResult(value):validateRealmResult(input,value);
          const trial=scope==='world'?applyWorldEdits(world,result.edits,{preview:true}):null;
          recordDevelopment(world,actor,'SOFTWARE_TEST_PASSED',{path,revision:age.revision,component:scope});
          if(decision.action==='execute'){
            if(scope!=='world'||!result.baseline||result.time!==undefined||result.software||
              result.realm!==undefined||result.reads||result.sourceReads)
              throw new Error('A single run returns {baseline:true,edits}. Use install for persistent frame controls.');
            const observe=trackEffects(world,result.edits);
            // Validate and reserve the historical receipt before publishing
            // any effects. No asynchronous work can split this transaction.
            const changes=trial;
            const release=recordWorldRelease(world,actor,'WORLD_PROGRAM_RAN',
              {path,revision,goal:project.goal,hash:age.files[path],component:'world',changes,firstExecutionWorldMinute:from});
            applyWorldEdits(world,result.edits);
            release.effects=observe();
            feedback(project,'Executed revision '+revision+'. Changed '+(changes.join(', ')||'no fields')+diagnostic);
            return true;
          }
          if(decision.action==='install'){
            const release=recordWorldRelease(world,actor,'WORLD_RULE_INSTALLED',{path,revision:age.revision,component:scope,goal:project.goal,hash:age.files[path]});
            age.installation={path,revision:age.revision,files:{...age.files},actorId:actor.id,worldMinute:world.clock.worldMinute,
              releaseId:release.eventId,sourceRevision,sourceImports,scope,reads,sourceReads,applied:0,changes:[],fault:null};
          }
          feedback(project,scope==='world'
            ?`World test passed at revision ${age.revision}. ${trial.length} edits accepted in the trial frame.${diagnostic}`
            :`Test passed at revision ${age.revision}. Environment temperature ${result.environment.temperatureC}.`);
          break;
        }
        case 'tool': {
          path=guestPath(decision.path);
          const chain=decision.chain===true&&world.runtime?.singularityEnabled===true;
          if(decision.chain===true&&!chain)throw new Error('Singularity is inactive');
          if(chain&&typeof decision.body==='string'){
            const source='export function develop({input,files,views,sources,frame,realm,revision,evaluation}){\n'+decision.body+'\n}';
            const version=await writeWorldFiles(world,actor,decision.revision,[{path,source}],'editor',sourceFiles);
            project.opened=[{path,start:1,column:0}];
            decision={...decision,revision:version.revision};
          }
          if(decision.revision!==age.revision||!age.files[path])throw new Error('Choose a tool at the current revision');
          const now=world.clock.worldMinute;
          const frame=worldInput(world,now,now,normalizeWorldReads(decision.reads),
            sourceFiles,normalizeSourceReads(decision.sourceReads));
          const imports=continuation?filesAtRevision(age,continuation.revision):age.files;
          const files=Object.fromEntries(Object.entries(age.files).map(([name,hash])=>
            [name,hash===null?null:age.sources[hash]]));
          const result=await run(world,path,'develop',{
            ...frame,evaluation:continuation?.evaluation??null,input:decision.input??null,files,
          },imports);
          if(decision.revision!==age.revision)throw new Error('Workspace changed during tool execution');
          const report=typeof result?.report==='string'?result.report.trim():'';
          const writes=Array.isArray(result?.edits)&&result.edits.length>0;
          if(!writes&&(!report||result?.install||result?.start||result?.edits!==undefined))
            throw new Error('Return a report string or non-empty file edits');
          if(chain&&result.next&&(result.install||result.start))throw new Error('Choose a successor or deploy this turn');
          if(writes)await writeWorldFiles(world,actor,decision.revision,result.edits,path,sourceFiles);
          feedback(project,report||`Tool wrote workspace revision ${age.revision}`);
          recordDevelopment(world,actor,'SOFTWARE_TOOL_EXECUTED',{path,revision:age.revision,
            ...(chain?{sourceRevision:continuation?.revision??decision.revision,report:report.slice(0,200)}:{})});
          if(chain&&result.next)scheduleTool(world,actor,path,result.next);
          if(result.start&&writes){
            const {path,name,input,links,reads,sourceReads,intervalMinutes}=result.start;
            return turn(world,actor,{action:'start',revision:age.revision,path,name,input,links,reads,sourceReads,intervalMinutes});
          }
          if(result.install)return turn(world,actor,{action:'install',scope:'world',revision:age.revision,
            path:result.install.path,reads:result.install.reads,sourceReads:result.install.sourceReads});
          break;
        }
        case 'remove': {
          if(decision.revision!==age.revision)throw new Error('Use the current revision');
          if(!age.installation)throw new Error('No rule is installed');
          recordWorldRelease(world,actor,'WORLD_RULE_REMOVED',{component:age.installation.scope||'environment',revision:age.revision,
            previousReleaseId:age.installation.releaseId??null});
          age.installation=null;
          feedback(project,'Default simulation restored');
          break;
        }
        default: throw new Error('Unknown development tool');
      }
    }catch(error){
      if(error.transient){
        if(continuation){
          continuation.nextMinute=world.clock.worldMinute+TOOL_INTERVAL;
          age.toolQueue.push(continuation);
        }
        console.error('CYMONIA_PROGRAMMABLE_EXECUTOR_UNAVAILABLE',error.message);
        return true;
      }
      feedback(project,error.message);
      recordDevelopment(world,actor,'SOFTWARE_FAILED',{action:String(decision.action).slice(0,32),path:path??null,message:project.feedback});
    }
    return true;
  }

  function prepareRule(world,from,to,scope){
    const age=world.programmableAge,installation=age?.installation;
    if(!installation||installation.fault)return null;
    const mount=installation.sourceRevision===sourceRevision?sourceFiles:installation.sourceImports||{};
    const sourceImports=mount===sourceFiles?{...installation.sourceImports}:null;
    try{
      const input=scope==='world'?worldInput(world,from,to,installation.reads||[],sourceFiles,installation.sourceReads,installation.actorId):frameInput(world,from,to);
      const read=value=>{
        try{return {input,result:scope==='world'?normalizeWorldResult(value):validateRealmResult(input,value),sourceImports};}
        catch(error){return {error};}
      };
      const value=run(world,installation.path,scope==='world'?'stepWorld':'step',input,installation.files,mount,sourceImports);
      return dispatch?value.then(read,error=>({error})):read(value);
    }catch(error){return {error};}
  }

  function recordFault(world,installation,to,error){
    if(error.transient){
      console.error('CYMONIA_PROGRAMMABLE_EXECUTOR_UNAVAILABLE',error.message);
      return;
    }
    const age=world.programmableAge;
    installation.fault=String(error.message).slice(0,FEEDBACK_LIMIT);
    const release=age.releases?.find(item=>item.eventId===installation.releaseId);
    if(release){release.fault=installation.fault;release.faultWorldMinute=to;}
    const project=age.projects[installation.actorId];
    if(project)feedback(project,installation.fault);
    recordDevelopment(world,{id:installation.actorId},'WORLD_RULE_FAULT',{path:installation.path,
      revision:installation.revision,message:installation.fault});
  }

  function recordExecution(world,installation,from,to,changed){
    const first=installation.applied++===0;
    installation.lastExecutionWorldMinute=to;
    if(installation.scope==='world')installation.lastChanges=changed;
    if(!first)return;
    installation.changes=changed;
    const release=world.programmableAge.releases?.find(item=>item.eventId===installation.releaseId);
    if(release){release.firstExecutionWorldMinute=to;release.changes=changed;}
    recordDevelopment(world,{id:installation.actorId},'WORLD_RULE_EXECUTED',{path:installation.path,
      revision:installation.revision,from,to,changes:changed,component:installation.scope||'environment'});
  }

  function prepareEnvironment(world,from,to){return prepareRule(world,from,to,'environment');}
  function prepareWorld(world,from,to){return prepareRule(world,from,to,'world');}

  async function applyWorld(world,from,to,prepared){
    if(!prepared)return false;
    const age=world.programmableAge,installation=age.installation;
    if(prepared.error){recordFault(world,installation,to,prepared.error);return false;}
    const {result,sourceImports}=prepared;
    let changes;
    const observe=trackEffects(world,result.edits);
    try{changes=applyWorldEdits(world,result.edits);}
    catch(error){recordFault(world,installation,to,error);return false;}
    const effects=observe();
    if(effects.length){
      installation.effects=effects;
      installation.effectMinute=to;
      const release=age.releases?.find(r=>r.eventId===installation.releaseId);
      if(release&&!release.effects){release.effects=effects;release.effectMinute=to;}
    }
    if(sourceImports)installation.sourceImports=sourceImports;
    if(result.reads)installation.reads=result.reads;
    if(result.sourceReads)installation.sourceReads=result.sourceReads;
    if(result.realm!==undefined)age.realm=result.realm;
    if(result.time!==undefined){
      if(result.time===null)delete age.time;
      else age.time={...result.time,anchor:to};
      changes.push('time');
    }
    installation.replacesSimulation=!result.baseline;
    if(!result.baseline)world.clock.worldMinute=to;
    recordExecution(world,installation,from,to,changes);
    if(result.software){
      const {revision,edits,install}=result.software,actor={id:installation.actorId};
      try{
        const version=await writeWorldFiles(world,actor,revision,edits,installation.path,sourceFiles);
        if(install)await turn(world,actor,{action:'install',scope:'world',revision:version.revision,
          path:install.path,reads:install.reads,sourceReads:install.sourceReads});
      }catch(error){
        recordDevelopment(world,actor,'SOFTWARE_FAILED',{action:'publish',path:installation.path,
          message:String(error.message).slice(0,FEEDBACK_LIMIT)});
      }
    }
    return !result.baseline;
  }

  function applyEnvironment(world,from,to,baseline,prepared){
    if(!prepared){baseline(world,from,to);return;}
    const age=world.programmableAge,installation=age.installation;
    if(prepared.error){
      recordFault(world,installation,to,prepared.error);
      baseline(world,from,to);
      return;
    }
    const {input,result,sourceImports}=prepared;
    if(sourceImports)installation.sourceImports=sourceImports;
    const changes=installation.applied===0?Object.keys(result.environment).filter(key=>
      JSON.stringify(result.environment[key])!==JSON.stringify(input.environment[key])):null;
    world.environment=result.environment;age.realm=result.realm;
    renewNaturalResources(world,from,to);
    recordExecution(world,installation,from,to,changes);
  }

  function stepEnvironment(world,from,to,baseline){
    return applyEnvironment(world,from,to,baseline,prepareEnvironment(world,from,to));
  }

  return {discover,context,turn,pulseApplication,stepEnvironment,prepareEnvironment,applyEnvironment,prepareWorld,applyWorld};
}
