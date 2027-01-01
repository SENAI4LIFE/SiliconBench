import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { compile } from "../../src/core/netlist.ts";
import { safeFilter } from "../../src/core/board.ts";
import { normalizeProject } from "../../src/core/project.ts";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { legacyPcbPins } from "../../src/circuit/boards.ts";
import { emptyCircuit, readCircuit, pinWorld, rotate, releaseLegacySeating, type Rot, type CircuitDoc } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { createEvaluator } from "../../src/circuit/incremental.ts";
import { CircuitRuntime } from "../../src/circuit/runtime.ts";
import { AvrUno, parseHex } from "../../src/mcu/avr.ts";
import { Ring } from "../../src/core/ring.ts";
import { validateGltfAllocations, imageDimensions } from "../../src/importers/gltf-limits.ts";
import { pdfBlob } from "../../src/ui/resources.ts";
import { sanitizeSvg } from "../../src/ui/board-view.ts";
import { buildViewer, templateFromDocument } from "../../src/ui/viewer-export.ts";
import { appendTrace, MAX_HISTORY_SAMPLES, pixelTrace } from "../../src/ui/trace.ts";
import { HISTORY_LIMITS, pushHistory } from "../../src/ui/history.ts";
import { drawThumbnail, CircuitView } from "../../src/ui/circuit-view.ts";
import { Notebook } from "../../src/ui/notebook.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { storage } from "../../src/ui/dom.ts";
import { fingerprint } from "../../src/ui/identity.ts";
import { TestRunner } from "../../src/ui/test-runner.ts";
import type { Workbench } from "../../src/ui/workbench.ts";
import { createRunner } from "../../src/engine/runner.ts";
import type { BoardDef } from "../../src/core/board.ts";
import type { ProjectPackage } from "../../src/core/project.ts";

const source = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const board = JSON.parse(source("public/boards/c5g/board.json")) as BoardDef;
const project = normalizeProject(JSON.parse(source("public/examples/counter/counter.json")));
const firmware = (words = [0xcfff]) => {
  const bytes = words.flatMap(w => [w & 255, w >> 8]), record = [bytes.length, 0, 0, 0, ...bytes];
  return ":" + [...record, -record.reduce((a,b) => a+b,0) & 255].map(b => b.toString(16).padStart(2,"0")).join("") + "\n:00000001FF";
};
const gltf = (json: object) => new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, ...json })).buffer as ArrayBuffer;

test("security 1: template executable elements must be direct HTML children with exact types", () => {
  const node = (id: string, localName: string, textContent: string, type = "", namespaceURI = "http://www.w3.org/1999/xhtml") => ({ id, localName, textContent, namespaceURI, children: [], getAttribute: (name: string) => name === "type" ? type : null });
  const app = node("siliconbench-app", "script", "YWJj", "application/gzip+base64"), boot = node("siliconbench-boot", "script", "trusted()"), style = node("siliconbench-style", "style", "body{}");
  const doc = { body: { children: [app, boot] }, head: { children: [style] } };
  const shell = () => templateFromDocument(doc as unknown as Document);
  assert.match(shell()!, /trusted\(\)/);
  const svg = node("spoof", "svg", ""); svg.children = [node("siliconbench-boot", "text", "attack()", "", "http://www.w3.org/2000/svg")] as never;
  doc.body.children.unshift(svg); assert.doesNotMatch(shell()!, /attack/);
  doc.body.children = [svg, app]; assert.equal(shell(), null);
  doc.body.children = [app, { ...boot, namespaceURI: "http://www.w3.org/2000/svg" }]; assert.equal(shell(), null);
  doc.body.children = [app, { ...boot, localName: "div" }]; assert.equal(shell(), null);
  doc.body.children = [app, { ...boot, getAttribute: () => "application/json" }]; assert.equal(shell(), null);
  doc.body.children = [app, boot, boot]; assert.equal(shell(), null);
  doc.body.children = [app, boot]; doc.head.children = [{ ...style, localName: "text" }]; assert.equal(shell(), null);
  doc.head.children = [style, node("siliconbench-notices", "script", "</script><script>attack()", "text/plain")]; assert.equal(shell(), null);
});

test("security 1: imported SVG IDs, hrefs and paint references receive a private namespace", () => {
  class ElementStub {
    localName: string; nodeName: string; children: ElementStub[] = []; attrs = new Map<string,string>();
    constructor(name: string, attrs: Record<string,string> = {}) { this.localName = name;this.nodeName = name;this.attrs = new Map(Object.entries(attrs)); }
    get id() { return this.attrs.get("id") ?? ""; } set id(value: string) { this.attrs.set("id",value); }
    get attributes() { return [...this.attrs].map(([name,value]) => ({name,value,localName:name})); }
    setAttribute(name:string,value:string) {this.attrs.set(name,value);} removeAttribute(name:string) {this.attrs.delete(name);}
    querySelectorAll(selector:string): ElementStub[] { const all = this.children.flatMap(c=>[c,...c.querySelectorAll("*")]);return selector==="[id]"?all.filter(e=>e.id):all; }
  }
  const root = new ElementStub("svg",{id:"art-front"}), text = new ElementStub("text",{id:"siliconbench-boot"}), gradient = new ElementStub("linearGradient",{id:"paint"}), use = new ElementStub("use",{href:"#siliconbench-boot",fill:"url(#paint)","data-on":'{"filter":"url(#paint)"}'});
  root.children = [text,gradient,use];
  const previousParser = Object.getOwnPropertyDescriptor(globalThis,"DOMParser"), previousDocument = Object.getOwnPropertyDescriptor(globalThis,"document");
  Object.defineProperty(globalThis,"DOMParser",{configurable:true,value:class {parseFromString(){return {documentElement:root,querySelector:()=>null};}}});
  Object.defineProperty(globalThis,"document",{configurable:true,value:{importNode:(node:unknown)=>node}});
  try { sanitizeSvg("ignored by test parser");assert.match(text.id,/^sb-art-\d+-siliconbench-boot$/);assert.equal(use.attrs.get("href"),"#"+text.id);assert.equal(use.attrs.get("fill"),`url(#${gradient.id})`);assert.equal(JSON.parse(use.attrs.get("data-on")!).filter,`url(#${gradient.id})`);assert.match(source("src/ui/workbench.ts"),/lens.querySelector\("use"\)!.setAttribute\("href", "#" \+/); }
  finally {for(const [key,descriptor] of [["DOMParser",previousParser],["document",previousDocument]] as const) {if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}}
});

test("security 2: schematic blobs reject HTML and always force PDF MIME", async () => {
  await assert.rejects(pdfBlob(new Blob(["<html><script>attack()</script></html>"], { type: "application/pdf" })), /valid PDF/);
  await assert.rejects(pdfBlob(new Blob(["%PDF-1.7\ntruncated"])), /valid PDF/);
  assert.equal((await pdfBlob(new Blob(["%PDF-1.7\n%%EOF"], { type: "text/html" }))).type, "application/pdf");
  assert.match(source("src/ui/workbench.ts"), /data-schematic-frame[^>]*sandbox=""/);
});

test("security 3: right-nested shifts have linear generated code and bounded replication", () => {
  let expression = "a";
  for (let i = 0; i < 36; i++) expression = `a << (${expression})`;
  const sim = compile(`module t(input [7:0] a, output [7:0] y); assign y=${expression}; endmodule`);
  sim.write("a", 1); sim.settle(); assert.equal(Number(sim.read("y")), 2);
  assert.throws(() => compile("module t(input a, output [65535:0] y); assign y={65536{a}}; endmodule"), /code exceeds budget/);
});

test("security 4: wiring grammar excludes every variable repetition form", () => {
  for (const pattern of ["^" + "a?".repeat(30) + "a{30}$", "a?", "a*", "a+", "a{2}", "(a|aa)", "\\1"]) assert.equal(safeFilter(pattern), false, pattern);
  for (const pattern of ["^HEX[23]", "^(?!CLOCK_50_B[56])", "^D[0-9]$", "D0|D1"]) assert.equal(safeFilter(pattern), true, pattern);
});

test("security 5: glTF decoded accessor, aggregate geometry, graph and texture budgets", () => {
  const accessor = { count: 3, type: "VEC3", componentType: 5126 };
  assert.doesNotThrow(() => validateGltfAllocations(gltf({ accessors: [accessor], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }] })));
  for (const json of [
    { accessors: [{ ...accessor, count: 2 ** 30 }] },
    { accessors: Array(10).fill({ ...accessor, count: 1_000_000 }) },
    { nodes: [{ children: [0] }] },
    { nodes: Array.from({length:100},(_,i) => i ? {children:[i-1]} : {}) },
    { scenes: Array.from({length:17},()=>({nodes:[]})) },
    { nodes: [{ children: [2] }, { children: [2] }, {}] },
    { extensionsUsed: ["KHR_draco_mesh_compression"] }
  ]) assert.throws(() => validateGltfAllocations(gltf(json)), /allocation limits/);
  const png = new Uint8Array(24), view = new DataView(png.buffer); view.setUint32(0,0x89504e47); view.setUint32(4,0x0d0a1a0a); view.setUint32(12,0x49484452); view.setUint32(16,100000); view.setUint32(20,100000);
  assert.deepEqual(imageDimensions(png), [100000,100000]);
  assert.throws(() => validateGltfAllocations(gltf({ images: [{ uri: "data:image/png;base64," + Buffer.from(png).toString("base64") }] })), /allocation limits/);
  assert.match(source("src/ui/import-page.ts"), /validateGltfAllocations\(m.data\)/);
});

test("accuracy 1/7/8: Pico numbering stays official after swapping rows, licence and bridge wording", () => {
  const pico = CATALOG.find(d => d.type === "raspberry-pi-pico")!, pins = new Map(pico.pins.map(p => [p.id,p]));
  assert.equal(pins.get("P1")!.label, "GP0"); assert.equal(pins.get("P40")!.label, "VBUS"); assert.equal(pins.get("P20")!.label,"GP15"); assert.equal(pins.get("P21")!.label,"GP16");
  assert.ok(pins.get("P1")!.y > pins.get("P40")!.y); assert.equal(pins.get("P1")!.x,pins.get("P40")!.x);
  assert.ok(pins.get("P20")!.x > pins.get("P1")!.x); assert.equal(pins.get("P20")!.x,pins.get("P21")!.x);
  assert.match(pico.licence!, /Unrestricted.*LICENSE.txt/);
  assert.doesNotMatch(source("src/ui/circuit-view.ts"), /may lose startup serial output/);
  assert.match(source("src/ui/circuit-view.ts"), /preserves startup serial output and stops QEMU/);
});

test("accuracy 2/3: erased flash is FF; external reset retains SRAM and EXTRF", () => {
  const bytes = parseHex(firmware()); assert.equal(bytes[2],255); assert.equal(bytes.at(-1),255);
  const uno = new AvrUno(firmware()); uno.cpu.data[0x100] = 17; uno.cpu.data[0x8ff] = 42; uno.cpu.data[0x54] = 0;
  uno.setReset(true); assert.equal(uno.cpu.data[0x100],17); assert.equal(uno.cpu.data[0x8ff],42); assert.equal(uno.cpu.data[0x54],2);
  uno.setReset(false); uno.reset(); assert.equal(uno.cpu.data[0x100],0); assert.equal(uno.cpu.data[0x54],1);
});

test("accuracy 4/5/6: unsupported operations stop with explicit diagnostics", () => {
  const disabled = new AvrUno(firmware([0x9588,0xcfff])); disabled.run(0.01,1000);assert.equal(disabled.diagnostic,null);
  const sleep = new AvrUno(firmware([0x9588,0xcfff])); sleep.cpu.data[0x53] = 1; sleep.run(1,1000); assert.equal(sleep.cpu.pc,0); assert.equal(sleep.diagnostic,"AVR SLEEP");
  for (const address of [0x4c,0x4e]) for (const action of ["read","write"]) { const uno = new AvrUno(firmware()); if (action === "read") uno.cpu.readData(address); else uno.cpu.writeData(address,1); uno.run(1,1000); assert.equal(uno.diagnostic,null,"SPI is emulated"); assert.ok(uno.cpu.cycles > 0); }
  for (const address of [0xb8,0xbc]) { const twi = new AvrUno(firmware()); twi.cpu.readData(address); twi.cpu.writeData(address,0); twi.run(1,1000); assert.equal(twi.diagnostic,null,"TWI is emulated for modelled I2C devices"); }
  const uno = new AvrUno(firmware()); uno.setReferences(5,null); uno.cpu.writeData(0x7c,0); uno.cpu.writeData(0x7a,0xc7); assert.equal(uno.diagnostic,"external AREF"); assert.equal(uno.cpu.data[0x7a] & 0x40,0);
});

test("regression 1: every migrated board preserves all seated and unseated contacts at every rotation", () => {
  const dimensions: Record<string, [number,number]> = { "arduino-nano": [17,8], "arduino-uno-r3": [27,21], "arduino-mega-2560": [40,21], "icebreaker": [28,15], "esp32-devkitc-v4": [21,11] };
  const perf = CATALOG.find(d => d.type === "perfboard")!;
  for (const [type,[w,h]] of Object.entries(dimensions)) for (const rot of [0,90,180,270] as Rot[]) for (const hostType of ["breadboard-full","perfboard"]) {
    const def = CATALOG.find(d => d.type === type)!, oldPins = legacyPcbPins.get(def.pins) ?? def.pins.map(p => ({...p,x:20-p.x}));
    const old = {...def,w,h,pins:oldPins}, inst = {id:"u",type,x:2,y:2,rot};
    const host = {id:"host",type:hostType,x:0,y:0}, hostDef = CATALOG.find(d => d.type === hostType)!;
    const holes = new Map(hostDef.pins.map(p => [pinWorld(hostDef,host,p).map(n => n.toFixed(5)).join(","),"host:"+p.id]));
    const joints = hostType === "perfboard" ? perf.pins.map(p => ({at:"host:"+p.id,quality:"good"})) : [];
    const doc = readCircuit({version:1,parts:[host,inst],wires:[],joints});
    const nets = buildNets(doc);
    for (const pin of oldPins) {
      const expected = holes.get(pinWorld(old,inst,pin).map(n => n.toFixed(5)).join(","));
      assert.equal(nets.seated.get("u:"+pin.id),expected,`${type} ${rot} ${hostType} ${pin.id}`);
      if (expected) assert.equal(nets.net("u:"+pin.id),nets.net(expected));
    }
    const saved = readCircuit(JSON.parse(JSON.stringify(doc))); assert.deepEqual([...buildNets(saved).seated],[...nets.seated]);
    releaseLegacySeating(saved,"u"); assert.equal(saved.legacySeating,undefined);
  }
  assert.deepEqual(rotate({w:17,h:8},{x:2,y:1},90),[6,2]);
});

test("regression 2: Notebook migrates the actual docs:project-name storage key", () => {
  const memory = new Map<string,string>(), get = mock.method(storage,"get",(key: string) => memory.get(key) ?? null), set = mock.method(storage,"set",(key: string,value: string) => {memory.set(key,value);return true;});
  const render = mock.method(Notebook.prototype as unknown as {render():void},"render",()=>{});
  try {
    const saved = [{id:"page",title:"Saved edits",blocks:[]}]; memory.set("docs:legacy-project",JSON.stringify(saved));
    const root = {classList:{add(){}}} as unknown as HTMLElement;
    const notebook = new Notebook(root,"content-fingerprint",[],()=>null,true,"legacy-project");
    assert.deepEqual(notebook.docs,saved); assert.equal(memory.get("docs:content-fingerprint:"+fingerprint([])),JSON.stringify(saved));
  } finally {render.mock.restore();get.mock.restore();set.mock.restore();}
});

test("regression 3: oversized project packages reject before asynchronous setup", () => {
  for (const [name,count] of [["parts",2001],["wires",5001],["joints",20001]] as const) assert.throws(() => normalizeProject({...project,circuit:{[name]:Array(count).fill({})}}),/Circuit exceeds document limits/);
});

test("regression 4: case comparison coerces all mixed-width operands to unsigned", () => {
  for (const [selector,label] of [["a","4'shf"],["4'shf","a"],["4'shf","8'h0f"]]) {
    const sim = compile(`module t(input [7:0] a, output reg y); always @* case (${selector}) ${label}: y=1'b1; default: y=1'b0; endcase endmodule`);
    sim.write("a",15);sim.settle();assert.equal(Number(sim.read("y")),1);
  }
});

test("regression 5: replay waits for subcycle checks and stimulus at 1 Hz", async () => {
  let now = 0; const seen: number[] = [], waits: number[] = [];
  const timer = mock.method(performance,"now",()=>now);
  const b = {project:{clockHz:1},board:{def:{inputs:[{id:"sw",pins:["P"],mode:"toggle",active:1}]}},info:{pins:{}},speed:()=>1,settled:async()=>{},redraw(){},host:{send(){}},frame:{ports:{}},litState:{},testExecution:false} as unknown as Workbench;
  const runner = new TestRunner(b);
  Object.assign(runner,{wait:async(ms: number)=>{waits.push(ms);now+=ms;}});
  try {await runner.runReplay({name:"test",stimulus:[[250,"sw","1"]],scenarios:[]}, {name:"test",from:0,to:500,checks:[{label:"Check",at:125,expect:[]}]},true,()=>seen.push(now),ms=>seen.push(ms));assert.ok(waits.includes(125));assert.equal(now,500);assert.ok(seen.includes(250));}
  finally {timer.mock.restore();}
});

test("regression 6/7: offline viewer embeds resources and preserves literal replacement tokens", async () => {
  const fetcher = mock.method(globalThis,"fetch",async(url: string | URL | Request)=> new Response(String(url).endsWith(".pdf") ? "%PDF-1.7\n%%EOF" : new Uint8Array([1,2,3]),{headers:{"Content-Type":String(url).endsWith(".pdf")?"application/pdf":"image/png"}}));
  const shell = '<title>Viewer</title><script type="application/gzip+base64" id="siliconbench-data"></script><script>trusted()</script>';
  try {
    const docs = [{id:"p",title:"p",blocks:[{type:"image",src:"./images/a.png",alt:"a"},{type:"pdf",src:"docs/a.pdf",title:"a"}]}];
    const title = "Dollar $' $& $` $$";
    const html = await buildViewer(shell,{} as never,{...project,docs} as ProjectPackage,{title});
    assert.ok(html.includes(`<title>${title.replace(/&/g,"&amp;")}</title>`));assert.equal(html.match(/trusted\(\)/g)?.length,1);
    const packed = html.match(/id="siliconbench-data">([^<]+)/)![1], data = JSON.parse(gunzipSync(Buffer.from(packed,"base64")).toString());
    for (const block of data.project.docs[0].blocks) assert.match(block.src,/^data:/);
    assert.equal(docs[0].blocks[0].src,"./images/a.png");
    fetcher.mock.mockImplementation(async()=>new Response("missing",{status:404}));
    await assert.rejects(buildViewer(shell,{} as never,{...project,docs} as ProjectPackage),/Cannot embed.*images\/a.png/);
  } finally {fetcher.mock.restore();}
});

test("performance 1: runner includes execution work and keeps a fixed frame cadence", () => {
  let now = 0; const callbacks: (()=>void)[] = [], delays: number[] = [], elapsed: number[] = [];
  const time = mock.method(performance,"now",()=>now), timeout = mock.method(globalThis,"setTimeout",((fn:()=>void,delay:number)=>{callbacks.push(fn);delays.push(delay);return 1;}) as typeof setTimeout), clear = mock.method(globalThis,"clearTimeout",()=>{});
  const runner = createRunner(()=>{},16);
  try {runner.send({type:"init",board,project}); const engine = runner.engine()!; engine.advance = ms => {elapsed.push(ms);now+=7;};now=16;callbacks.shift()!();assert.equal(delays.at(-1),9);now=32;callbacks.shift()!();assert.deepEqual(elapsed,[16,16]);}
  finally {runner.stop();time.mock.restore();timeout.mock.restore();clear.mock.restore();}
});

test("performance 2: drag movement is coalesced to one animation frame", () => {
  const callbacks: FrameRequestCallback[] = [], previous = Object.getOwnPropertyDescriptor(globalThis,"requestAnimationFrame");
  Object.defineProperty(globalThis,"requestAnimationFrame",{configurable:true,value:(callback:FrameRequestCallback)=>{callbacks.push(callback);return callbacks.length;}});
  let updates = 0;
  const view = Object.assign(Object.create(CircuitView.prototype),{movementFrame:0,moving:null,updateMovement(){updates++;}});
  try {view.queueMovement("a");view.queueMovement("b");assert.equal(callbacks.length,1);assert.equal(view.moving,"b");callbacks[0](0);assert.equal(updates,1);}
  finally {if(previous)Object.defineProperty(globalThis,"requestAnimationFrame",previous);else Reflect.deleteProperty(globalThis,"requestAnimationFrame");}
});

test("performance 3: electrical partitions update incrementally and AVR input resolves before the next instruction", () => {
  const doc: CircuitDoc = {...emptyCircuit(),parts:[{id:"u",type:"arduino-uno-r3",x:100,y:100},{id:"idle",type:"led",x:200,y:200}],wires:[{id:"w",a:"u:D13",b:"u:D2"}],firmware:{u:firmware([0x9a25,0x9a2d,0xb109,0x982d,0xb119,0xcfff])}};
  const evaluator = createEvaluator(doc,buildNets(doc)); evaluator.update();assert.equal(evaluator.update().evaluated,0);
  assert.equal(evaluator.update({drive:new Map([["u:D13",1]])}).evaluated,1);
  const runtime = new CircuitRuntime();runtime.configure(doc);runtime.update({powered:true,running:true,testing:false,pins:{}});runtime.advance(0.01,1000);
  const uno = runtime.mcus.get("u")!.mcu as AvrUno;assert.equal(uno.cpu.data[16]&4,4);assert.equal(uno.cpu.data[17]&4,0);assert.equal(runtime.packet().mcus.length,1);
});

test("performance 4: zero AVR budget executes nothing and preserves timing debt", () => {
  const uno = new AvrUno(firmware());uno.run(1,0);assert.equal(uno.cpu.cycles,0);assert.equal(uno.pendingCycles,16000);uno.run(0,1000);assert.ok(uno.cpu.cycles>=16000);
});

test("performance 5: every snapshot insertion has entry and byte caps", () => {
  const history: string[] = []; for(let i=0;i<1000;i++)pushHistory(history,String(i));assert.equal(history.length,HISTORY_LIMITS.entries);
  for(let i=0;i<100;i++)pushHistory(history,"x".repeat(300000));assert.ok(history.reduce((n,s)=>n+s.length*2,0)<=HISTORY_LIMITS.bytes);
  assert.doesNotMatch(source("src/ui/circuit-view.ts"), /this\.undo\.push/);
});

test("performance 6/11/12: listeners dispose, analyser scrolls, touch wire controls have 44px targets", () => {
  const workbench = source("src/ui/workbench.ts"), css = source("src/ui/styles.css");
  assert.match(workbench,/phone.addEventListener\("change"[^\n]+signal: this.disposer.signal/);
  assert.match(workbench,/if \(e.key === "Escape" && !card.hidden\)[^\n]+signal: this.disposer.signal/);
  assert.match(workbench,/class="sb-analyzer-content"><canvas/);assert.match(css,/\.sb-analyzer-content[^}]*min-height: 0[^}]*overflow: auto/);
  assert.match(css,/@media \(pointer: coarse\)[\s\S]*\.cv-colors[^}]*flex-wrap: wrap/);assert.match(css,/\.cv-colors button[^}]*width: 44px; height: 44px/);
});

test("performance 7/8: trace ingestion is bounded, pixel aggregation preserves pulses, ring ordering survives wrap", () => {
  const history: [number,string][] = [[0,"0"]];appendTrace(history,Array.from({length:100000},(_,i)=>[i,String(i%2)]));assert.equal(history.length,MAX_HISTORY_SAMPLES);
  const pixels = pixelTrace(history,history[0][0],99999,100);assert.ok(pixels.length<=202);assert.equal(pixels.at(-1)?.[1],"1");
  const ring = new Ring<number>(3);for(let i=0;i<100;i++)ring.push(i);assert.deepEqual(ring.ordered(),[97,98,99]);ring.keepLast();ring.push(100);assert.deepEqual(ring.ordered(),[99,100]);
});

test("performance 9/10: catalog defers PCB geometry and thumbnail fallback keeps the full drawing", () => {
  for(const path of ["src/circuit/catalog.ts","src/circuit/boards.ts"]) assert.doesNotMatch(source(path),/import .* from "\.\/pcb\/(?!types)/);
  const metadataText = source("src/circuit/pcb-metadata.ts");
  const metadata = JSON.parse(metadataText.slice(metadataText.indexOf(" = ") + 3).trim().replace(/;$/, ""));
  for (const pcb of Object.values(metadata) as {tracks:{top:unknown[]}}[]) assert.equal(pcb.tracks.top.length,0);
  const uno = CATALOG.find(d=>d.type==="arduino-uno-r3")!;assert.match(drawThumbnail(uno),/data-pcb-pads/);assert.match(drawThumbnail(uno),/data-ref="ZU4"/);
  assert.match(source("src/main.ts"), /tab === "library" && !libraryMounted/);assert.match(source("src/ui/circuit-view.ts"), /shown\(\) \{ this.mountEditor\(\)/);
});


test("performance 10: unopened circuit editor still drives FPGA inputs without mounting geometry", () => {
  const commands: {type:string;levels?:Record<string,number|null>}[] = [];
  const b = {
    board:{def:{...board,wiring:{tables:{"GPIO 2x20":[["GPIO0","PIN"]]}}}},
    project:{...project,circuit:{...emptyCircuit(),parts:[{id:"f",type:"fpga-board",x:100,y:100},{id:"u",type:"arduino-uno-r3",x:200,y:200}],wires:[{id:"w",a:"u:5V",b:"f:P1"}]}},
    host:{send:(command:{type:string})=>commands.push(command)},info:{pins:{PIN:{}}},frame:{powered:true,pins:{PIN:null}},externalTicks:[]
  } as unknown as Workbench;
  const root = {querySelector:()=>null};Object.defineProperty(root,"innerHTML",{set(){throw Error("Hidden editor must not mount");}});
  const view = new CircuitView(root as unknown as HTMLElement,b);
  try {assert.ok(commands.some(c=>c.type==="external"&&c.levels?.PIN===1));assert.equal(view.doc.parts.length,2);}
  finally {view.dispose();}
});


test("regression 1: moving a host releases all retained contacts of seated migrated boards", () => {
  const doc = emptyCircuit();doc.legacySeating = {"u:P1":"host:h1_1","u:P2":null,"v:P1":"other:h1_1"};
  releaseLegacySeating(doc,"host");assert.deepEqual(doc.legacySeating,{"v:P1":"other:h1_1"});
});

test("performance 3: every engine frame forwards pause and pin updates to the circuit", () => {
  assert.match(source("src/ui/workbench.ts"), /this.frame = f;\s*this.circuit\?\.frameChanged\(\)/);
  let paint: unknown;
  const view = Object.assign(Object.create(CircuitView.prototype),{simulate(value:unknown){paint=value;}});
  view.frameChanged();assert.equal(paint,false);
});


test("performance 3: worker failure closes execution and exposes its diagnostic", () => {
  let closed = false, evaluated = false;
  const view = Object.assign(Object.create(CircuitView.prototype),{disposed:false,remote:{close(){closed=true;}},remotePending:true,remoteMcus:new Map(),simulate(){evaluated=true;}});
  view.workerFailed("Circuit worker failed");assert.equal(closed,true);assert.equal(evaluated,true);assert.equal(view.remote,null);assert.equal(view.remotePending,false);assert.equal(view.runtimeError,"Circuit worker failed");
});


test("accuracy 4/5/6: not-emulated diagnostics are translated with intact text", () => {
  const language = getLang();
  try {setLang("pt");assert.equal(t("{part}: {feature} not emulated; execution stopped.",{part:"u",feature:"SPI"}),"u: SPI n\u00e3o emulado; execu\u00e7\u00e3o interrompida.");assert.equal(t("external AREF"),"AREF externo");}
  finally {setLang(language);}
});
