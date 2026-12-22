import {readFileSync} from 'node:fs';
import {loadMachine} from '../worker/src/vendor/quickjs.js';
import {executeGuest} from '../worker/src/guest-javascript.js';

const wasm=new WebAssembly.Module(readFileSync(new URL('../worker/src/vendor/quickjs.wasm',import.meta.url)));
const machine=await loadMachine(wasm);
const path='/workspace/response.js';

// A new VM for every batch. No import graph, IO, law, test labels or scores.
export function execute(source,input){
  return executeGuest(machine,{path,entry:'predict',input,readFile:name=>name===path?source:undefined});
}
