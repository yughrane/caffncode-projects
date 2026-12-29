// Runs LibreOffice for one old Office file, then goes away. engine.js starts it.
// It is a worker of its own because LibreOffice needs a plain script, and gives its memory back only when it ends.
const open = (blob, type) => new Response(blob.stream().pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': type } });

// Phones allow less memory, so ask for less until they agree. It starts at 256 MB and grows when a file needs it.
function makeMemory() {
  for (const maximum of [32768, 16384, 8192]) try { return new WebAssembly.Memory({ initial: 4096, maximum, shared: true }); } catch { /* try less */ }
  throw new Error('No memory');
}

self.onmessage = async ({ data: { engine, wasm, data, fonts, file, from, to } }) => {
  try {
    const [module, files, ...letters] = await Promise.all([
      WebAssembly.compileStreaming(open(wasm, 'application/wasm')),
      open(data, '').arrayBuffer(),
      ...fonts.map(async ([name, blob]) => [name, new Uint8Array(await open(blob, '').arrayBuffer())]),
    ]);
    const input = new Uint8Array(await file.arrayBuffer()), memory = makeMemory();
    const office = await new Promise((ready, failed) => {
      self.Module = {
        mainScriptUrlOrBlob: engine, wasmMemory: memory, getPreloadedPackage: () => files, print() {}, printErr() {},
        // One helper at a time. More could need a new thread in the middle of a file, and would wait for it forever.
        preRun: [() => { self.ENV.MAX_CONCURRENCY = '1'; }],
        instantiateWasm(imports, done) { WebAssembly.instantiate(module, imports).then((instance) => done(instance, module), failed); return {}; },
        onRuntimeInitialized: () => ready(self.Module),
        onAbort: (why) => failed(new Error(why)),
      };
      importScripts(engine);
    });
    const text = (value) => {
      const bytes = new TextEncoder().encode(value + '\0'), at = office._malloc(bytes.length);
      new Uint8Array(memory.buffer).set(bytes, at);
      return at;
    };
    for (const [name, bytes] of letters) office.FS.writeFile(`/instdir/share/fonts/truetype/${name}`, bytes);
    office.FS.writeFile(`/tmp/in.${from}`, input);
    const kit = office._libreofficekit_hook(text('/instdir/program'));
    const doc = office._lok_documentLoad(kit, text(`file:///tmp/in.${from}`));
    if (!doc) return self.postMessage({ unread: true });
    if (!office._lok_documentSaveAs(doc, text(`file:///tmp/out.${to}`), text(to), text(''))) throw new Error('Not saved');
    self.postMessage({ blob: new Blob([office.FS.readFile(`/tmp/out.${to}`)]) });
  } catch (e) { self.postMessage({ error: String(e) }); }
};
