import {DurableObject} from 'cloudflare:workers';
import {SovereignWorld as Runtime} from './index.js';
export {default} from './index.js';

// Keep the existing SQLite class name and storage. Expose one read-only
// RPC method without publishing any of the internal mutation methods.
export class SovereignWorld extends DurableObject {
  #runtime;
  constructor(ctx,env){
    super(ctx,env);
    this.#runtime=new Runtime(ctx,env);
  }
  observerSnapshot(path,tag){return this.#runtime.observerSnapshot(path,tag);}
  fetch(request){return this.#runtime.fetch(request);}
  alarm(info){return this.#runtime.alarm(info);}
  webSocketMessage(ws,message){return this.#runtime.webSocketMessage(ws,message);}
  webSocketClose(ws,code,reason,clean){return this.#runtime.webSocketClose(ws,code,reason,clean);}
  webSocketError(ws,error){return this.#runtime.webSocketError(ws,error);}
}
