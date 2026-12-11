import {executeGuest,guestPath} from './guest-javascript.js';
import {hash32} from '../../world/rng.js';
import {renewNaturalResources} from '../../world/environment.js';
import {
  discoverProgramming,recordDevelopment,recordWorldRelease,updateDevelopmentGoal,validateRealmResult,worldFile,writeWorldFiles,
} from '../../world/programmable-age.js';

const FEEDBACK_LIMIT=600;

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

export function createProgrammableHost(machine,sourceFiles,sourceRevision,{dispatch=null}={}){
  function run(world,path,entry,input,files,mount=sourceFiles,imports=null){
    const age=world.programmableAge,minute=world.clock.worldMinute;
    const seed=hash32(`${world.seed}|${minute}|${path}`);
    if(dispatch)return dispatch({
      path,entry,input,seed,minute,
      files:Object.fromEntries(Object.entries(files).map(([name,hash])=>[name,age.sources[hash]])),
      sourceRevision:mount===sourceFiles?sourceRevision:null,
      mount:mount===sourceFiles?null:mount,
      knownImports:Object.keys(imports||{}),
    }).then(({value,imports:discovered})=>{
      if(imports&&discovered)Object.assign(imports,discovered);
      return value;
    });
    return executeGuest(machine,{path,entry,input,minute,seed,readFile:name=>{
      const source=worldFile(age,mount,name,files);
      if(imports&&Object.hasOwn(mount,name))imports[name]=source;
      return source;
    }});
  }

  function discover(world,actor){
    return discoverProgramming(world,actor,sourceRevision);
  }

  function context(world,actor){
    const age=world.programmableAge,project=age?.projects[actor.id];
    const facts=(actor.plans||[]).slice(-5).map(plan=>({status:plan.status,activity:plan.affordanceFamily,
      actions:plan.actions?.map(action=>action.type)}));
    return {
      actor:{id:actor.id,body:{hydration:actor.body.hydration,calories:actor.body.calories,health:actor.body.health},
        position:actor.position,curiosity:actor.psychology.curiosity,recentWork:facts},
      conditions:{temperature:world.environment.temperatureC,precipitation:world.environment.precipitation},
      revision:age?.revision??0,sourceRevision,minute:world.clock.worldMinute,
      project:project?{goal:project.goal,feedback:project.feedback,files:project.opened.map(({path,start})=>{
        const lines=worldFile(age,sourceFiles,path)?.split('\n')||[];
        return {path,start,lineCount:lines.length,text:lines.slice(start-1,start+17).join('\n').slice(0,3000)};
      })}:null,
      installation:age?.installation?{path:age.installation.path,revision:age.installation.revision,fault:age.installation.fault||null}:null,
      projects:Object.values(age?.projects||{}).slice(-8).map(({actorId,goal})=>({actorId,goal})),
      workspace:Object.keys(age?.files||{}).slice(0,80),
      sourceTree:Object.keys(sourceFiles),
    };
  }

  async function turn(world,actor,decision){
    if(!decision||decision.action==='pass')return false;
    if(!world.programmableAge){
      if(decision.action!=='read'||typeof decision.goal!=='string'||!decision.goal.trim())return false;
      let firstPath;
      try{firstPath=guestPath(decision.path);}catch{return false;}
      if(!Object.hasOwn(sourceFiles,firstPath))return false;
      discover(world,actor);
    }
    const age=world.programmableAge,project=updateDevelopmentGoal(world,actor,decision.goal);
    if(!project)return false;
    project.worldMinute=world.clock.worldMinute;
    let path;
    try{
      switch(decision.action){
        case 'read': {
          path=guestPath(decision.path);
          if(typeof worldFile(age,sourceFiles,path)!=='string')throw new Error('World file does not exist');
          const start=Number.isSafeInteger(decision.start)?Math.max(1,decision.start):1;
          project.opened=[...project.opened.filter(item=>item.path!==path),{path,start}].slice(-2);
          feedback(project,`Opened ${path} at line ${start}`);
          recordDevelopment(world,actor,'SOFTWARE_SOURCE_READ',{path,start});
          break;
        }
        case 'edit': {
          const version=await writeWorldFiles(world,actor,decision.revision,decision.edits);
          feedback(project,`Saved workspace revision ${version.revision}`);
          break;
        }
        case 'test':
        case 'install': {
          path=guestPath(decision.path);
          if(decision.revision!==age.revision)throw new Error('Test the current workspace revision');
          if(!path.startsWith('/workspace/')||!Object.hasOwn(age.files,path))throw new Error('Choose a module in the workspace');
          const input=frameInput(world,world.clock.worldMinute,world.clock.worldMinute+1);
          const sourceImports={},installedFiles=age.files,revision=age.revision;
          const result=validateRealmResult(input,await run(world,path,'step',input,installedFiles,sourceFiles,sourceImports));
          if(age.revision!==revision)throw new Error('Workspace changed during the test');
          recordDevelopment(world,actor,'SOFTWARE_TEST_PASSED',{path,revision:age.revision});
          if(decision.action==='install'){
            // Pin every import to this revision. Later edits become live only on installation.
            const release=recordWorldRelease(world,actor,'WORLD_RULE_INSTALLED',{path,revision:age.revision,component:'environment'});
            age.installation={path,revision:age.revision,files:{...age.files},actorId:actor.id,worldMinute:world.clock.worldMinute,
              releaseId:release.eventId,sourceRevision,sourceImports,applied:0,changes:[],fault:null};
          }
          feedback(project,`Test passed at revision ${age.revision}. Environment temperature ${result.environment.temperatureC}.`);
          break;
        }
        case 'tool': {
          path=guestPath(decision.path);
          if(decision.revision!==age.revision||!Object.hasOwn(age.files,path))throw new Error('Choose a tool at the current revision');
          const result=await run(world,path,'develop',{input:decision.input??null,files:Object.fromEntries(
            Object.entries(age.files).map(([name,hash])=>[name,age.sources[hash]])),
          },age.files);
          if(!Array.isArray(result?.edits)||!result.edits.length)throw new Error('Tool must return a non-empty edits array');
          const version=await writeWorldFiles(world,actor,decision.revision,result.edits,path);
          feedback(project,`Tool wrote workspace revision ${version.revision}`);
          recordDevelopment(world,actor,'SOFTWARE_TOOL_EXECUTED',{path,revision:version.revision});
          break;
        }
        case 'remove': {
          if(decision.revision!==age.revision)throw new Error('Use the current revision');
          if(!age.installation)throw new Error('No rule is installed');
          recordWorldRelease(world,actor,'WORLD_RULE_REMOVED',{component:'environment',revision:age.revision,
            previousReleaseId:age.installation.releaseId??null});
          age.installation=null;
          feedback(project,'Default environment rule restored');
          break;
        }
        default: throw new Error('Unknown development tool');
      }
    }catch(error){
      if(error.transient){
        console.error('CYMONIA_PROGRAMMABLE_EXECUTOR_UNAVAILABLE',error.message);
        return true;
      }
      feedback(project,error.message);
      recordDevelopment(world,actor,'SOFTWARE_FAILED',{action:String(decision.action).slice(0,32),path:path??null,message:project.feedback});
    }
    return true;
  }

  function prepareEnvironment(world,from,to){
    const age=world.programmableAge,installation=age?.installation;
    if(!installation||installation.fault)return null;
    const input=frameInput(world,from,to);
    const mount=installation.sourceRevision===sourceRevision?sourceFiles:installation.sourceImports||{};
    const sourceImports=mount===sourceFiles?{...installation.sourceImports}:null;
    const read=value=>{
      try{return {input,result:validateRealmResult(input,value),sourceImports};}
      catch(error){return {error};}
    };
    try{
      const value=run(world,installation.path,'step',input,installation.files,mount,sourceImports);
      return dispatch?value.then(read,error=>({error})):read(value);
    }catch(error){return {error};}
  }

  function applyEnvironment(world,from,to,baseline,prepared){
    if(!prepared){baseline(world,from,to);return;}
    const age=world.programmableAge,installation=age.installation;
    if(prepared.error){
      if(prepared.error.transient){
        console.error('CYMONIA_PROGRAMMABLE_EXECUTOR_UNAVAILABLE',prepared.error.message);
      }else{
        installation.fault=String(prepared.error.message).slice(0,FEEDBACK_LIMIT);
        const release=age.releases?.find(item=>item.eventId===installation.releaseId);
        if(release){release.fault=installation.fault;release.faultWorldMinute=to;}
        const project=age.projects[installation.actorId];
        if(project)feedback(project,installation.fault);
        recordDevelopment(world,{id:installation.actorId},'WORLD_RULE_FAULT',{path:installation.path,
          revision:installation.revision,message:installation.fault});
      }
      baseline(world,from,to);
      return;
    }
    const {input,result,sourceImports}=prepared;
    if(sourceImports)installation.sourceImports=sourceImports;
    const first=installation.applied===0;
    const changes=first?Object.keys(result.environment).filter(key=>
      JSON.stringify(result.environment[key])!==JSON.stringify(input.environment[key])):null;
    world.environment=result.environment;age.realm=result.realm;
    renewNaturalResources(world,from,to);
    installation.applied++;
    if(first){
      installation.changes=changes;
      const release=age.releases?.find(item=>item.eventId===installation.releaseId);
      if(release){release.firstExecutionWorldMinute=to;release.changes=changes;}
      recordDevelopment(world,{id:installation.actorId},'WORLD_RULE_EXECUTED',{path:installation.path,
        revision:installation.revision,from,to,changes});
    }
  }

  function stepEnvironment(world,from,to,baseline){
    return applyEnvironment(world,from,to,baseline,prepareEnvironment(world,from,to));
  }

  return {discover,context,turn,stepEnvironment,prepareEnvironment,applyEnvironment};
}
