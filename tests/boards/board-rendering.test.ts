import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { CATALOG, fpgaTemplate, type PartDef } from "../../src/circuit/catalog.ts";
import { loadBoardGeometry, restoreBoardFills } from "../../src/circuit/pcb-load.ts";
import { boardViewBox, drawBoard, drawPart, drawThumbnail } from "../../src/ui/circuit-view.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { buildLibrary } from "../../src/ui/library.ts";
import { buildViewer } from "../../src/ui/viewer-export.ts";
import { normalizeProject } from "../../src/core/project.ts";
import type { BoardPackage } from "../../src/core/board.ts";
import { emptyCircuit, readCircuit } from "../../src/circuit/model.ts";

type Box = [number, number, number, number];
type Matrix = [number, number, number, number, number, number];
const identity: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (a: Matrix, b: Matrix): Matrix => [a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1],
  a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3], a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]];
function transform(s = ""): Matrix {
  let m = identity;
  for (const [, name, args] of s.matchAll(/(matrix|rotate|translate|scale)\(([^)]+)\)/g)) {
    const v = args.trim().split(/[ ,]+/).map(Number);
    let n: Matrix;
    if (name === "matrix") n = v as Matrix;
    else if (name === "translate") n = [1, 0, 0, 1, v[0], v[1] ?? 0];
    else if (name === "scale") n = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else {
      const a = v[0] * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), x = v[1] ?? 0, y = v[2] ?? 0;
      n = [c, s, -s, c, x - c*x + s*y, y - s*x - c*y];
    }
    m = multiply(m, n);
  }
  return m;
}
function bounds(b: Box, m: Matrix): Box {
  const pts = [[b[0], b[1]], [b[0]+b[2], b[1]], [b[0], b[1]+b[3]], [b[0]+b[2], b[1]+b[3]]]
    .map(([x,y]) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]]);
  const xs = pts.map(p=>p[0]), ys = pts.map(p=>p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs)-Math.min(...xs), Math.max(...ys)-Math.min(...ys)];
}
const attrs = (s: string) => Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
const decode = (s: string) => s.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,"&");
const cross = (a: Box, b: Box) => a[0] < b[0]+b[2]-1e-7 && b[0] < a[0]+a[2]-1e-7 && a[1] < b[1]+b[3]-1e-7 && b[1] < a[1]+a[3]-1e-7;
const inside = (a: Box, b: Box) => b[0]>=a[0]-1e-7 && b[1]>=a[1]-1e-7 && b[0]+b[2]<=a[0]+a[2]+1e-7 && b[1]+b[3]<=a[1]+a[3]+1e-7;

/** Inspect actual emitted text, including inherited transforms; do not reuse the layout solver. */
function texts(svg: string) {
  const stack: { matrix: Matrix; hidden: boolean }[] = [{ matrix: identity, hidden: false }];
  const out: { text: string; id: string; owner?: string; box: Box; size: number; matrix: Matrix }[] = [];
  for (const match of svg.matchAll(/<\/?[\w:-]+\b[^>]*>/g)) {
    const tag = match[0];
    if (tag.startsWith("</")) { stack.pop(); continue; }
    const a = attrs(tag), parent = stack.at(-1)!, matrix = multiply(parent.matrix, transform(a.transform));
    const hidden = parent.hidden || a.display === "none" || a.visibility === "hidden" || a.opacity === "0";
    if (tag.startsWith("<text ") && !hidden) {
      const text = decode(svg.slice(match.index!+tag.length, svg.indexOf("</text>",match.index)).replace(/<[^>]+>/g,""));
      const size = Number(a["font-size"]), width = 0.6*size*[...text].length, x = Number(a.x), y = Number(a.y);
      const dx = a["text-anchor"] === "end" ? -width : a["text-anchor"] === "middle" ? -width/2 : 0;
      out.push({ text, id: a["data-board-label"], owner: a["data-label-owner"], size, matrix,
        box: bounds([x+dx,y-size,width,size*1.25],matrix) });
    }
    if (!tag.endsWith("/>")) stack.push({ matrix, hidden });
  }
  return out;
}

function obstacles(d: PartDef) {
  const st = d.style!, out: { name: string; box: Box; owner?: string; pad?: boolean }[] = [];
  for (const c of st.components ?? []) if (c.w && c.h) {
    out.push({name:`body ${c.ref}`, owner:c.ref, box:bounds([c.x,c.y,c.w,c.h],transform(`rotate(${c.rot ?? 0} ${c.x+c.w/2} ${c.y+c.h/2})`))});
    if (!st.pcb && c.kind === "ic" && Math.min(c.w,c.h)>=1.2) for (const b of [[c.x,c.y-.18,c.w,.18],[c.x,c.y+c.h,c.w,.18],[c.x-.18,c.y,.18,c.h],[c.x+c.w,c.y,.18,c.h]] as Box[])
      out.push({name:`lead ${c.ref}`,box:b,pad:true});
    if (!st.pcb && c.kind === "regulator") out.push({name:`tab ${c.ref}`,box:[c.x+c.w*.2,c.y-.15,c.w*.6,.15],pad:true});
  }
  for (const h of st.headers) out.push({name:"header body",box:h});
  for (const [x,y,r] of st.holes ?? []) out.push({name:"mounting ring / hole",box:[x-r-.12,y-r-.12,2*(r+.12),2*(r+.12)]});
  for (const [x,y,w,h,rot] of st.pcb?.pads ?? []) out.push({name:"copper pad / plated hole",pad:true,box:bounds([-w/2,-h/2,w,h],transform(`translate(${x} ${y}) rotate(${rot})`))});
  for (const [x,y,r] of st.pcb?.vias ?? []) out.push({name:"via",box:[x-r,y-r,2*r,2*r]});
  if (!st.pcb) for (const p of d.pins) out.push({name:`hole ${p.id}`,box:[p.x-.2,p.y-.2,.4,.4]});
  return out;
}
const c5g = JSON.parse(readFileSync(new URL("../../public/boards/c5g/board.json",import.meta.url),"utf8"));
const table = c5g.wiring.tables["GPIO 2x20"] as string[][];
const fpga = fpgaTemplate(c5g.name,Object.fromEntries(table.map(r=>[r[0],r[1]])),"JP9");
const boards = [...CATALOG.filter(d=>d.category === "boards"),fpga];
assert.equal(boards.length,14);

for (const phase of ["metadata", "loaded PCB"]) {
  if (phase === "loaded PCB") await Promise.all(boards.map(d=>loadBoardGeometry(d.type)));
  // Capture now so hydration cannot change the metadata fixture before the test runs.
  for (const d of boards) {
    const markup = drawPart(d,{id:"board",type:d.type,x:0,y:0}), labels = texts(markup), reserved = obstacles(d), view = boardViewBox(d).split(" ").map(Number) as Box;
    const cadAngles = new Map((d.style?.pcb?.texts ?? []).map((t,i) => [t.role === "reference" ? `ref-${t.part}` : `cad-text-${i}`, t.rotation]));
    test(`${d.type} (${phase}): every visible label is readable, complete, clear and inside preview bounds`,()=>{
      assert.ok(labels.length >= d.pins.length);
      assert.equal(labels.length,new Set(labels.map(l=>l.id)).size,"every text goes through the common placement path");
      for (const l of labels) {
        assert.ok(l.id && l.text && l.size>=.28,`unreadable label ${l.text}`);
        const [a,b,c,e] = l.matrix, angle = Math.atan2(b,a)*180/Math.PI;
        assert.ok(a*e-b*c>0,`mirrored ${l.text}`);
        // Every label reads from the top view; CAD text keeps its axis (same angle, or turned 180 degrees in place).
        assert.ok(angle>=-90.00001 && angle<90.00001,`upside-down ${l.text}`);
        const cadAngle = cadAngles.get(l.id);
        if (cadAngle !== undefined) assert.ok(Math.abs(Math.sin((angle-cadAngle)*Math.PI/180))<1e-7,`changed CAD text axis ${l.text}`);
        assert.ok(inside(view,l.box),`clipped ${l.text}`);
        const owner = l.owner ? reserved.find(o=>o.owner===l.owner) : undefined;
        for (const o of reserved) {
          // Device markings printed entirely on their own package are intentional.
          if (owner && inside(owner.box,l.box) && (o===owner || o.pad && inside(owner.box,o.box))) continue;
          assert.ok(!cross(l.box,o.box),`${l.text} x ${o.name}`);
        }
      }
      for (let i=0;i<labels.length;i++) for (const other of labels.slice(i+1)) assert.ok(!cross(labels[i].box,other.box),`${labels[i].text} x ${other.text}`);
      for (const p of d.pins) {
        const actual=labels.filter(l=>l.id===p.id);
        assert.equal(actual.length,1,`missing/duplicate pin ${p.id}`);
        assert.ok(actual[0].size>=.28-1e-9 && actual[0].size<=.36+1e-9,`pin label size outside the legible range ${p.id}`);
        const printed = d.type==="icebreaker" && p.power===undefined ? p.id.split("_").at(-1) : p.label ?? p.id;
        assert.equal(actual[0].text,`${d.role==="fpga" ? `${p.number} ` : ""}${printed}`);
      }
      const outline = d.style?.outline ?? [[-.5,-.5],[d.w-.5,-.5],[d.w-.5,d.h-.5],[-.5,d.h-.5]];
      const inOutline=(x:number,y:number)=> {
        let result=false;
        for(let i=0,j=outline.length-1;i<outline.length;j=i++) {
          const [ax,ay]=outline[j],[bx,by]=outline[i];
          if(Math.abs((x-ax)*(by-ay)-(y-ay)*(bx-ax))<1e-7 && x>=Math.min(ax,bx)-1e-7 && x<=Math.max(ax,bx)+1e-7 && y>=Math.min(ay,by)-1e-7 && y<=Math.max(ay,by)+1e-7) return true;
          if((ay>y)!==(by>y) && x<(bx-ax)*(y-ay)/(by-ay)+ax) result=!result;
        }
        return result;
      };
      const cornersInside=(b:Box)=>[[b[0],b[1]],[b[0]+b[2],b[1]],[b[0],b[1]+b[3]],[b[0]+b[2],b[1]+b[3]]].every(([x,y])=>inOutline(x,y));
      if (d.type === "raspberry-pi-pico-2-w") {
        for (const p of d.pins) assert.ok(inOutline(p.x, p.y), `outside pin ${p.id}`);
      }
      const distance=(x:number,y:number,b:Box)=>Math.hypot(Math.max(b[0]-x,0,x-b[0]-b[2]),Math.max(b[1]-y,0,y-b[1]-b[3]));
      for (const l of labels) {
        const pin=d.pins.find(p=>p.id===l.id), component=d.style?.components?.find(c=>l.id===`ref-${c.ref}` || l.id===`name-${c.ref}`);
        if (pin) {
          assert.ok(distance(pin.x,pin.y,l.box)<=1.8,`detached pin ${pin.id}`);
          if (!cornersInside(l.box)) {
            assert.notEqual(d.role,"fpga","FPGA labels must stay inside its outline");
            const segDist=(x:number,y:number,o:number[][])=>Math.min(...o.map((a,i)=>{const b=o[(i+1)%o.length],dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(x-a[0]-t*dx,y-a[1]-t*dy);}));
            // Distance to the real outline, so notched or protruding edges count as edges.
            const edge=segDist(pin.x,pin.y,outline);
            assert.ok(edge<=1.85,`outside label for interior pin ${pin.id}`);
          }
        } else {
          assert.ok(cornersInside(l.box),`outside component/board label ${l.text}`);
          // CAD designators keep the manufacturer's placement, which may sit beside the body: measure the gap to the body itself.
          if (component) {
            const body=[component.x,component.y,component.w,component.h] as Box, gap=Math.max(body[0]-l.box[0]-l.box[2],l.box[0]-body[0]-body[2],0)+Math.max(body[1]-l.box[1]-l.box[3],l.box[1]-body[1]-body[3],0);
            assert.ok(d.style?.pcb ? gap<=1.2 : distance(component.x+component.w/2,component.y+component.h/2,l.box)<=.9,`detached designator ${l.text}`);
          }
        }
      }
      const leaders=[...markup.matchAll(/<path data-label-leader="([^"]+)" d="M([\d.e+ -]+)L([\d.e+ -]+)"/g)].map(m=>({id:m[1],a:m[2].split(" ").map(Number),b:m[3].split(" ").map(Number)}));
      const intersects=(a:number[],b:number[],c:number[],e:number[])=>{
        const orient=(p:number[],q:number[],r:number[])=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
        return orient(a,b,c)*orient(a,b,e)<=0 && orient(c,e,a)*orient(c,e,b)<=0 && Math.max(Math.min(a[0],b[0]),Math.min(c[0],e[0]))<=Math.min(Math.max(a[0],b[0]),Math.max(c[0],e[0])) && Math.max(Math.min(a[1],b[1]),Math.min(c[1],e[1]))<=Math.min(Math.max(a[1],b[1]),Math.max(c[1],e[1]));
      };
      for (const [i,l] of leaders.entries()) {
        assert.ok(Math.hypot(l.a[0]-l.b[0],l.a[1]-l.b[1])<=2.5,`long leader ${l.id}`);
        for (const o of reserved) {
          const [x,y,w,h]=o.box, corners=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
          assert.ok(!corners.some((p,i)=>intersects(l.a,l.b,p,corners[(i+1)%4])),`leader ${l.id} crosses ${o.name}`);
        }
        for(const other of leaders.slice(i+1)) assert.ok(!intersects(l.a,l.b,other.a,other.b),`crossing leaders ${l.id}/${other.id}`);
      }
      for(const c of d.style?.components ?? []) {
        const visible=c.side!=="bottom" && c.w && c.h && (!d.style?.pcb || Math.min(c.w,c.h)>.65 || c.kind==="led");
        if (visible && !labels.some(l=>l.id===`ref-${c.ref}`)) assert.ok(new RegExp(`<g[^>]*data-ref="${c.ref}"[^>]*><title>${c.ref}[^<]+</title>`).test(markup),`missing tooltip ${c.ref}`);
        if (visible && labels.some(l=>l.id===`name-${c.ref}`)) assert.equal(labels.find(l=>l.id===`name-${c.ref}`)?.text,c.name);

      }
      for(const [i,s] of (d.style?.silk ?? []).entries()) if (labels.some(l=>l.id===`silk-${i}`)) assert.equal(labels.find(l=>l.id===`silk-${i}`)?.text,s.text);
    });
  }
}

test("Library previews contain complete board artwork and its outside bounds",()=>{
  for (const d of boards) assert.equal(drawThumbnail(d),drawBoard(d));
  const root={innerHTML:"",querySelector:(s: string)=>s === ".lib-detail" ? { querySelector: () => ({}) } : null,querySelectorAll:()=>[]};
  buildLibrary(root as unknown as HTMLElement,"");
  for (const d of CATALOG.filter(d=>d.category==="boards")) {
    const match=root.innerHTML.match(new RegExp(`<svg data-board-preview="${d.type}" viewBox="([^"]+)"[^>]*>([\\s\\S]*?)</svg>`));
    assert.ok(match,d.type);
    assert.equal(match[1],boardViewBox(d));
    assert.equal(match[2],drawBoard(d));
  }
});


test("Library includes the Pico 2 W reference card and pin details", () => {
  const more = { innerHTML: "" };
  let open = false;
  const panel = { querySelector: (s: string) => s === "[data-pinout-detail]" ? more : {}, style: { setProperty() {} }, showModal() { open = true; } };
  const control = { dataset: { pinout: "raspberry-pi-pico-2-w" },
    setAttribute: () => {}, querySelector: () => ({ textContent: "" }), onclick: () => {} };
  const root = { innerHTML: "", querySelector: (s: string) => s === ".lib-detail" ? panel : null, querySelectorAll: (s: string) => s === "[data-pinout]" ? [control] : [] };
  buildLibrary(root as unknown as HTMLElement, "");
  const markup = root.innerHTML.match(/<article class="lib-card">\s*<div class="lib-thumb"><svg data-board-preview="raspberry-pi-pico-2-w"[\s\S]*?<\/article>/)?.[0];
  assert.ok(markup?.includes("<h3>Raspberry Pi Pico 2 W</h3>"));
  for (const doc of boards.find(d => d.type === control.dataset.pinout)!.docs!) assert.ok(markup!.includes(doc.url));
  control.onclick();
  assert.equal(open, true);
  assert.match(more.innerHTML, /J2\.1.*SWCLK.*J2\.2.*GND.*J2\.3.*SWDIO/);
  assert.match(more.innerHTML, /WL_GPIO0/);
  assert.match(more.innerHTML, /lib-power[^>]*>[^<]*<br><small>Main system supply input/);
});

test("exported HTML round trip keeps every board and FPGA connection on the shared renderer",async()=>{
  const circuit=emptyCircuit();
  circuit.parts=boards.map((d,i)=>({id:`board${i}`,type:d.type,x:i*45,y:0,rot:0,props:{}}));
  const project=normalizeProject({format:"siliconbench-project",formatVersion:1,name:"boards",board:"c5g",clockHz:1,
    netlist:"module top; endmodule",constraints:{name:"pins.qsf",text:""},circuit});
  const board={def:c5g,front:readFileSync(new URL("../../public/boards/c5g/front.svg",import.meta.url),"utf8")} as BoardPackage;
  const html=await buildViewer('<script type="application/gzip+base64" id="siliconbench-data"></script>',board,project);
  const data=JSON.parse(gunzipSync(Buffer.from(html.match(/id="siliconbench-data">([^<]+)/)![1],"base64")).toString());
  const withCopper = boards.filter(d => d.style?.pcb);
  assert.deepEqual(Object.keys(data.pcbFills).sort(), withCopper.map(d => d.type).sort());
  for (const def of withCopper) {
    const { top, bottom, transform } = def.style!.pcb!.fills;
    assert.deepEqual(data.pcbFills[def.type], { top, bottom, ...(transform ? { transform } : {}) });
  }
  assert.throws(() => restoreBoardFills({ "arduino-nano": { top: [[0, 'M1 1" aria-hidden="true']], bottom: [] } }), /Invalid embedded PCB fills/);
  restoreBoardFills(data.pcbFills);
  const restored=readCircuit(data.project.circuit,[fpga]);
  assert.equal(restored.parts.length,boards.length);
  assert.deepEqual(restored.parts,circuit.parts);
  const loadedFpga=fpgaTemplate(data.board.def.name,Object.fromEntries(data.board.def.wiring.tables["GPIO 2x20"].map((r:string[])=>[r[0],r[1]])),"JP9");
  assert.equal(drawBoard(loadedFpga),drawBoard(fpga));
  for(const p of restored.parts) {
    const def=boards.find(d=>d.type===p.type)!;
    assert.equal(drawPart(def,p),drawThumbnail(def));
  }
});

test("C5G GPIO physical numbering, balls, supplies and pin-1 marker retain document compatibility",()=>{
  const svg=drawBoard(fpga), signals=table.map(r=>r[0]);
  assert.deepEqual(fpga.pins.map(p=>[p.id,p.x,p.y]),Array.from({length:40},(_,i)=>[`P${i+1}`,3+Math.floor(i/2),i%2?6:5]));
  const physical=Array.from({length:40},(_,i)=>i===10?"5V":i===28?"3V3":i===11||i===29?"GND":signals.shift());
  fpga.pins.forEach((p,i)=>{
    assert.equal(p.number,String(i+1));
    assert.equal(p.label,physical[i]!.replace(/^GPIO(\d+)$/,"GPIO[$1]"));
    assert.equal(p.fpga,table.find(r=>r[0]===physical[i])?.[1]);
    if(p.fpga) assert.ok(svg.includes(p.fpga),`ball tooltip ${p.id}`);
  });
  assert.match(svg,/data-pin-one="P1"/);
  assert.ok(svg.includes("JP9 · GPIO 2x20") && svg.includes(c5g.name));
  const unknown=drawBoard(fpgaTemplate("Board",{}));
  assert.ok(!unknown.includes("PIN_"),"never invent a ball mapping");
});

test("C5G Top/PCB artwork retains unclipped FPGA markings and the documented GPIO header",()=>{
  const art=readFileSync(new URL("../../public/boards/c5g/front.svg",import.meta.url),"utf8");
  const chip=c5g.components.find((c:{id:string})=>c.id==="fpga");
  assert.ok(chip.name.includes("Cyclone V") && chip.name.includes("5CGXFC5C6F27C7N"));
  for(const name of ["ALTERA","Cyclone V","5CGXFC5C6F27C7N"]) {
    const tags=[...art.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)].filter(m=>m[2]===name);
    assert.ok(tags.length,name);
    assert.ok(tags.some(m=>{
      const a=attrs(m[0]), size=Number(a["font-size"]), w=.6*size*name.length+(name.length-1)*Number(a["letter-spacing"]??0);
      return inside(chip.rect,[Number(a.x)-w/2,Number(a.y)-size,w,size*1.25]);
    }),`clipped FPGA marking ${name}`);
  }
  assert.match(art,/>JP9<\/text>/);
  assert.equal(c5g.components.find((c:{id:string})=>c.id==="gpio").name,"GPIO 2x20");
});

test("new board UI text has Portuguese translations",()=>{
  const lang=getLang();
  try { setLang("pt"); for(const key of ["Pin 1","Shielded MCU and radio module.","USB power and serial programming interface.","Pulls module enable low.","Holds GPIO0 low for firmware download."]) assert.notEqual(t(key),key); }
  finally {setLang(lang);}
});

test("board thumbnail tooltips follow the selected interface language",()=>{
  const language=getLang(), d=boards.find(d=>d.type==="raspberry-pi-pico")!;
  try {
    setLang("en"); const english=drawThumbnail(d);
    setLang("pt"); const portuguese=drawThumbnail(d);
    assert.notEqual(portuguese,english);
    assert.ok(portuguese.includes(t("Buck-boost input decoupling.")));
    assert.ok(portuguese.includes(d.style!.components![0].source!));
  } finally {setLang(language);}
});
