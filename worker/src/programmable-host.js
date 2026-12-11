import wasm from './vendor/quickjs.wasm';
import {loadMachine} from './vendor/quickjs.js';
import {createProgrammableHost} from './programmable-runtime.js';

let runtime;
export function openProgrammableHost(){
  return runtime??=Promise.all([loadMachine(wasm),import('./kernel-source.generated.js')])
    .then(([machine,{kernelSource,sourceRevision}])=>createProgrammableHost(machine,kernelSource,sourceRevision))
    .catch(error=>{runtime=null;throw error;});
}
