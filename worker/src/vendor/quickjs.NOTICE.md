# QuickJS guest runtime

`quickjs.js` bundles `quickjs-emscripten-core@0.32.0` and
`@jitl/quickjs-wasmfile-release-sync@0.32.0` with esbuild 0.27.4. The adjacent
`quickjs.wasm` is the release variant's unmodified `emscripten-module.wasm`.
The MIT and upstream QuickJS notices are in `quickjs.LICENSE`.

The bundle's entry point is:

```js
import {newQuickJSWASMModuleFromVariant, newVariant} from 'quickjs-emscripten-core';
import sync from '@jitl/quickjs-wasmfile-release-sync';

export function loadMachine(wasmModule) {
  return newQuickJSWASMModuleFromVariant(newVariant(sync, {wasmModule}));
}
```

Build with `esbuild guest.mjs --bundle --platform=browser --format=esm
--minify --legal-comments=inline --outfile=worker/src/vendor/quickjs.js`.
