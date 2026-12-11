import {createProgrammableHost} from './programmable-runtime.js';
import {kernelSource,sourceRevision} from './kernel-source.generated.js';

export function openProgrammableHost(binding){
  if(!binding?.fetch)throw new Error('Programmable executor is not bound');
  let retryAfter=0;
  function unavailable(message,cause){
    retryAfter=Date.now()+15000;
    return Object.assign(new Error(message,{cause}),{transient:true});
  }
  async function dispatch(invocation){
    if(Date.now()<retryAfter)throw Object.assign(new Error('Programmable executor is temporarily unavailable'),{transient:true});
    let response,result;
    try{
      response=await binding.fetch(new Request('https://cymonia.internal/execute',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(invocation),
        signal:AbortSignal.timeout(1800),
      }));
      result=await response.json();
    }catch(error){
      throw unavailable('Programmable executor unavailable',error);
    }
    if(response.status>=500)throw unavailable(result.error||'Programmable executor unavailable');
    if(!response.ok)throw new Error(result.error||'Guest execution failed');
    return result;
  }
  return createProgrammableHost(null,kernelSource,sourceRevision,{dispatch});
}
