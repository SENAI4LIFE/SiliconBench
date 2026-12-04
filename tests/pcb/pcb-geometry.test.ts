import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyPcb, pcbLayer, assertPcb, pcbForScreen, type PcbPoint } from "../../src/core/pcb.ts";
import { paintPolygons } from "../../src/core/pcb-polygons.ts";
import { parseGerber, parseExcellon, detectPcbLayer } from "../../src/importers/gerber.ts";
import { parseEagleDocument, parseEagle, xml } from "../../src/importers/eagle-brd.ts";
import { parseKicadDocument } from "../../src/importers/kicad-pcb.ts";
import { pcbToBoard } from "../../src/core/pcb-package.ts";
import { pcbPrimitives, inferCopperConnectivity, hitPrimitive, primitive } from "../../src/ui/pcb-view/geometry.ts";
import { PcbView } from "../../src/ui/pcb-view/view.ts";
import { emptyCircuit, readCircuit, type CircuitDoc } from "../../src/circuit/model.ts";
import { partDef } from "../../src/circuit/catalog.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { evaluate } from "../../src/circuit/sim.ts";
import { createEvaluator } from "../../src/circuit/incremental.ts";
import { solveDC, type DCResult } from "../../src/circuit/dc.ts";
import { FailureTracker, stresses } from "../../src/circuit/ratings.ts";
import { importPartLibrary, exportPartLibrary } from "../../src/circuit/parts/custom.ts";
import { designPart } from "../../src/ui/designer/dialog.ts";
import { CircuitView } from "../../src/ui/circuit-view.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";
import { dimensionBounds, generatePart, toMM, type DesignOptions } from "../../src/ui/designer/generators.ts";
const header="%FSLAX24Y24*%%MOMM*%";
const rect=(x:number,y:number,w:number,h:number):PcbPoint[]=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const near=(a:number|null|undefined,b:number)=>assert.ok(a!=null&&Math.abs(a-b)<1e-8,`${a} != ${b}`);
test("PCB 1: reject untrusted layer sides before board conversion",()=>{
  const d=emptyPcb(),l=pcbLayer(d,"F.Cu");Reflect.set(l,"side",'<img src=x onerror=alert(1)>');
  assert.throws(()=>assertPcb(d),/layer metadata/);assert.throws(()=>pcbToBoard(d),/layer metadata/);
});
test("PCB 2: Gerber and XML tokenize long unterminated streams in linear time",()=>{
  const start=performance.now();
  for(const n of [48_000,96_000,192_000]){
    assert.throws(()=>parseGerber("X".repeat(n)),/Malformed/);
    assert.throws(()=>parseGerber("%"+"X".repeat(n)),/Malformed/);
    assert.throws(()=>xml("<".repeat(n)),/Malformed/);
    assert.throws(()=>xml('<a '+"x".repeat(n)+'>'),/Malformed/);
  }
  assert.ok(performance.now()-start<2000);
});
test("PCB 3: Eagle curves and cumulative package expansion are budgeted before sampling",()=>{
  const wrap=(body:string)=>`<eagle><drawing><board>${body}</board></drawing></eagle>`;
  for(const curve of ["Infinity","NaN","1e15","360","-360"])assert.throws(()=>parseEagleDocument(wrap(`<plain><wire x1="0" y1="0" x2="1" y2="1" width="0" layer="20" curve="${curve}"/></plain>`)),/curve/);
  const wire='<wire x1="0" y1="0" x2="1" y2="1" width="0.1" layer="21" curve="359"/>',pkg=`<libraries><library name="L"><packages><package name="P">${wire.repeat(100)}</package></packages></library></libraries>`,elements=`<elements>${Array.from({length:100},(_,i)=>`<element name="U${i}" library="L" package="P" x="0" y="0"/>`).join("")}</elements>`;
  assert.throws(()=>parseEagle(wrap(pkg+elements)),/geometry limit/);
});
test("PCB 4: Excellon LZ/TZ specify included zeros; decimals override either mode",()=>{
  for(const [mode,coord,inches] of [["LZ","0075",.75],["TZ","75",.0075],["TZ","7500",.75],["LZ",".75",.75]] as const){
    const d=parseExcellon(`INCH,${mode}\nT1C.04\nT1\nX${coord}Y0\nM30`);near(d.drills[0].at[0],inches*25.4);
  }
});
test("PCB 5: a clear stripe makes independently selectable copper fragments",()=>{
  for(const horizontal of [false,true]){
    const d=emptyPcb(),l=pcbLayer(d,"F.Cu");
    l.paths.push({id:"region",points:rect(0,0,10,10),width:0,filled:true},{id:"clear",points:horizontal?rect(-1,4,12,2):rect(4,-1,2,12),width:0,filled:true,polarity:"clear"},
      {id:"left",points:horizontal?[[1,1],[2,1]]:[[1,1],[1,2]],width:.2},{id:"right",points:horizontal?[[1,8],[2,8]]:[[8,1],[8,2]],width:.2});
    const groups=inferCopperConnectivity(d),items=pcbPrimitives(d),a=items.find(p=>p.sourceId==="region"&&hitPrimitive(p,[1,1]))!,b=items.find(p=>p.sourceId==="region"&&hitPrimitive(p,horizontal?[1,8]:[8,1]))!;
    assert.ok(a&&b);assert.notEqual(a.id,b.id);assert.notEqual(groups.left,groups.right);assert.equal(groups[a.id],groups.left);assert.equal(groups[b.id],groups.right);
  }
});
test("PCB 6: plated blind barrels contact only their retained layer span",()=>{
  for(const mode of ["layers","span"]){
    const d=emptyPcb();for(const [i,l] of ["F.Cu","In1.Cu","B.Cu"].entries()){const layer=pcbLayer(d,l);layer.order=i;layer.paths.push({id:`p${i}`,points:rect(-1,-1,2,2),width:0,filled:true});}
    d.drills.push({id:"d",at:[0,0],diameter:.5,plated:true,...(mode==="layers"?{layers:["F.Cu","In1.Cu"]}:{span:[1,2] as [number,number]})});
    const groups=inferCopperConnectivity(d);assert.equal(groups.p0,groups.p1);assert.notEqual(groups.p0,groups.p2);
  }
  const d=parseKicadDocument('(kicad_pcb (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (31 "B.Cu" signal)) (via blind (at 0 0) (size 1) (drill .5) (layers "F.Cu" "In1.Cu")))');
  assert.deepEqual(d.drills[0].layers,["F.Cu","In1.Cu"]);
});
test("PCB 7: standard holes and macro exposure-off stay transparent over existing copper",()=>{
  for(const aperture of ["%ADD11C,4X2*%","%AMRING*1,1,4,0,0*1,0,2,0,0*%%ADD11RING*%"]){
    const d=parseGerber(header+"%ADD10C,1*%"+aperture+"D10*X0Y0D03*D11*X0Y0D03*M02*","b.gtl"),items=pcbPrimitives(d);
    assert.equal(items.some(p=>hitPrimitive(p,[0,0])),true);assert.ok(d.layers[0].paths.every(p=>p.polarity==="dark"));
    const clear=parseGerber(header+"%ADD10C,1*%"+aperture+"D10*X0Y0D03*%LPC*%D11*X0Y0D03*M02*","b.gtl");
    assert.equal(pcbPrimitives(clear).some(p=>hitPrimitive(p,[0,0])),true);
  }
});
test("PCB 8: nested contours union; a cut-in within one contour remains a hole",()=>{
  const fill=(points:PcbPoint[])=>points.map(([x,y],i)=>`X${x*10000}Y${y*10000}D0${i?1:2}*`).join("");
  const d=parseGerber(header+"G36*"+fill(rect(0,0,10,10))+fill(rect(4,4,2,2))+"G37*M02*","b.gtl");
  assert.equal(pcbPrimitives(d).some(p=>hitPrimitive(p,[5,5])),true);
  const cut:PcbPoint[]=[[0,0],[10,0],[10,10],[0,10],[0,5],[4,5],[4,4],[6,4],[6,6],[4,6],[4,5],[0,5],[0,0]];
  const c=parseGerber(header+"G36*"+fill(cut)+"G37*M02*","b.gtl");assert.equal(hitPrimitive(pcbPrimitives(c)[0],[5,5]),false);
});
test("PCB 9: step-repeat replays entire blocks in Y then X order, including source links",()=>{
  const d=parseGerber(header+"%ADD10R,4X4*%%ADD11R,2X2*%%SRX2Y2I2J2*%D10*X0Y0D03*%LPC*%D11*X0Y0D03*%LPD*%%SR*%M02*","b.gtl");
  assert.deepEqual(d.layers[0].paths.map(p=>p.polarity),["dark","clear","dark","clear","dark","clear","dark","clear"]);
  assert.deepEqual(d.pads.map(p=>p.at),[[0,0],[0,2],[2,0],[2,2]]);
  const items=pcbPrimitives(d);assert.equal(items.some(p=>hitPrimitive(p,[0,1.5])),true);
  for(const pad of d.pads)assert.ok(d.layers[0].paths.some(p=>p.id===pad.sourcePath&&p.polarity==="dark"));
});
test("PCB 10: slots are centred and offset in the pad frame independently of footprint rotation",()=>{
  const d=parseKicadDocument('(kicad_pcb (footprint "P" (at 10 10 90) (layer "F.Cu") (pad "1" thru_hole oval (at 2 0 90) (size 4 3) (drill oval 3 1 (offset 1 0)) (layers "*.Cu"))))'),h=d.drills[0];
  near(h.at[0],10);near(h.at[1],8);near(h.end![0],10);near(h.end![1],6);near(h.diameter,1);
});
test("PCB 11: rounded corners, trapezoids and custom polygons preserve actual copper",()=>{
  const d=parseKicadDocument('(kicad_pcb (footprint "P" (at 0 0) (layer "F.Cu") (pad "1" smd roundrect (at 0 0) (size 4 2) (roundrect_rratio .1) (layers "F.Cu")) (pad "2" smd trapezoid (at 10 0) (size 4 2) (rect_delta 1 0) (layers "F.Cu")) (pad "3" smd custom (at 20 0) (size .2 .2) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 4 0) (xy 0 4)) (width 0) (fill yes))))))');
  const items=pcbPrimitives(d),hit=(id:string,at:PcbPoint)=>items.some(p=>p.id===id&&hitPrimitive(p,at));
  near(d.pads[0].radius,.2);assert.equal(hit(d.pads[0].id,[1.8,.8]),true);assert.equal(hit(d.pads[0].id,[1.99,.99]),false);
  assert.equal(hit(d.pads[1].id,[8.1,1.3]),true);assert.equal(hit(d.pads[1].id,[11.9,1.3]),false);
  assert.equal(hit(d.pads[2].id,[23,.5]),true);assert.equal(hit(d.pads[2].id,[23,3]),false);
  const screen=pcbForScreen({...d,yAxis:"up"});assert.ok(screen.pads[2].contours!.some(c=>c.some(p=>p[1]<0)));
});
test("PCB 12: X2 plated and non-plated drill flashes/routs preserve physical spans",()=>{
  for(const plated of [true,false]){
    const f=`${plated?"Plated":"NonPlated"},1,2,${plated?"PTH":"NPTH"}`;
    assert.equal(detectPcbLayer("unnamed.gbr",f),"Drill");
    const d=parseGerber(`%TF.FileFunction,${f}*%`+header+"%ADD10C,.8*%D10*X10000Y20000D03*X20000Y20000D02*X30000Y20000D01*M02*");
    assert.equal(d.drills.length,2);assert.equal(d.pads.length,0);assert.deepEqual(d.drills[0].span,[1,2]);assert.equal(d.drills[0].plated,plated);assert.deepEqual(d.drills[1].end,[3,2]);
  }
});
test("PCB 13: standalone G05 exits routing before subsequent drill coordinates",()=>{
  const d=parseExcellon("METRIC,TZ\nT1C.8\nT1\nG00X0Y0\nM15\nG01X1000Y0\nM16\nG05\nX2000Y0\nX3000Y0\nM30");
  assert.equal(d.drills.length,3);assert.deepEqual(d.drills[1].at,[2,0]);assert.equal(d.drills[1].end,undefined);
});
test("PCB 14: selection visits 100k coincident hits once without nested scans",()=>{
  const candidates=Array.from({length:100_000},(_,i)=>primitive(String(i),"F.Cu",[[0,0],[1,0]],1,false,"path"));
  // No nested array scan is needed, even when there are many hits.
  candidates.some=()=>{throw Error("nested scan");};const d=emptyPcb();pcbLayer(d,"F.Cu");let message="";
  const view=Object.assign(Object.create(PcbView.prototype), { opacity: new Map(), metadataPads: new Set(),measure:false,scale:1,index:{query:()=>candidates},doc:d,visible:new Map([["F.Cu",true]]),paintOrder:new WeakMap(candidates.map((p,i)=>[p,i])),groups:{},status:(s:string)=>message=s,draw(){}});
  const start=performance.now();Reflect.get(PcbView.prototype,"select").call(view,[.5,0]);assert.equal(message,"Connected copper");assert.ok(performance.now()-start<2000);
});
test("PCB 15: duplicate overlaps are pruned and every remaining candidate is budgeted",()=>{
  const d=emptyPcb(),l=pcbLayer(d,"F.Cu");for(let i=0;i<4000;i++)l.paths.push({id:`p${i}`,points:[[0,0],[1,0]],width:1});
  const start=performance.now(),groups=inferCopperConnectivity(d);assert.equal(groups.p0,groups.p3999);assert.ok(performance.now()-start<1500);
  for(let i=0;i<l.paths.length;i++)l.paths[i].width=1+i/10000;
  assert.throws(()=>inferCopperConnectivity(d),/Model limit:.*complexity limit/);
  assert.throws(()=>paintPolygons([{rings:[Array.from({length:5000},(_,i):PcbPoint=>[Math.cos(i),Math.sin(i)])]}]),/Model limit:/);
});
test("PCB 16: package conversion resolves each part directly through its pin IDs",()=>{
  const d=emptyPcb();pcbLayer(d,"F.Cu");for(let i=0;i<5000;i++){const id=`p${i}`;d.pads.push({id,number:"1",at:[i,0],size:[1,1],rotation:0,shape:"rect",layers:["F.Cu"]});d.parts.push({ref:`J${i}`,value:"",footprint:"Header",side:"top",position:[i,0],rotation:0,pins:[id]});}
  d.pads.filter=()=>{throw Error("full pad scan");};const board=pcbToBoard(d);assert.equal(board.def.components.length,5000);
});
test("PCB 17: Eagle plain circles, rectangles and curved polygons retain outlines and artwork",()=>{
  const d=parseEagleDocument('<eagle><drawing><board><plain><circle x="0" y="0" radius="10" width="0" layer="20"/><rectangle x1="20" y1="0" x2="22" y2="2" layer="20"/><polygon width="0" layer="20"><vertex x="30" y="0" curve="90"/><vertex x="32" y="2"/><vertex x="30" y="2"/></polygon><circle x="0" y="0" radius="1" width="0" layer="21"/><rectangle x1="0" y1="0" x2="1" y2="1" layer="21"/></plain></board></drawing></eagle>');
  assert.equal(d.outline.length,3);assert.equal(d.layers.find(l=>l.kind==="outline")!.paths.length,3);assert.equal(d.layers.find(l=>l.id==="F.SilkS")!.paths.length,2);assert.ok(d.outline[0].length>32);
});
test("PCB 18: G74 zero-length arcs stay zero and candidates must fit a quadrant",()=>{
  const d=parseGerber(header+"%ADD10C,.1*%D10*X10000Y0D02*G74*G03X10000Y0I10000J0D01*M02*","b.gtl");assert.deepEqual(d.layers[0].paths[0].points,[[1,0],[1,0]]);
  assert.throws(()=>parseGerber(header+"%ADD10C,.1*%D10*X10000Y0D02*G74*G03X-10000Y0I10000J0D01*M02*","b.gtl"),/single-quadrant/);
});
test("PCB 19: zero circular apertures retain non-imaging outline geometry",()=>{
  const d=parseGerber(header+"%ADD10C,0*%D10*X0Y0D02*X10000Y0D01*X10000Y10000D01*X0Y10000D01*X0Y0D01*M02*","b.gko");assert.equal(d.outline[0].length,5);assert.equal(d.layers[0].paths[0].width,0);assert.equal(d.layers[0].paths[0].nonImaging,true);
  const copper=parseGerber(header+"%ADD10C,0*%D10*X0Y0D03*M02*","b.gtl");assert.deepEqual(inferCopperConnectivity(copper),{});
  for(const shape of ["R","O","P"])assert.throws(()=>parseGerber(header+`%ADD10${shape},0X2*%`),/aperture size/);
});
test("PCB 20: legacy positive image polarity is accepted explicitly",()=>{
  const d=parseGerber(header+"%IPPOS*%%ADD10C,.5*%D10*X0Y0D03*M02*","b.gtl");assert.equal(d.pads.length,1);assert.throws(()=>parseGerber(header+"%IPNEG*%"),/Negative/);
});

const circuit=(types:string[],pairs:[string,string][]=[]):CircuitDoc=>({...emptyCircuit(),parts:types.map((type,i)=>({id:`p${i}`,type,x:i*100,y:0})),wires:pairs.map(([a,b],i)=>({id:`w${i}`,a,b}))});
test("SOLVER 1: cascaded registers sample old outputs atomically; toggle feedback is stable",()=>{
  for(const toggle of [false,true]){
    const doc=circuit(["74hc74"],toggle?[["p0:6","p0:2"]]:[["p0:5","p0:12"],["p0:3","p0:11"]]),nets=buildNets(doc),memory=new Map(),drive=new Map<string,0|1>([["p0:14",1],["p0:7",0],["p0:1",0],["p0:4",1],["p0:13",0],["p0:10",1],["p0:3",0]]);
    if(!toggle)drive.set("p0:2",1);evaluate(doc,nets,{drive},memory);drive.set("p0:1",1);drive.set("p0:13",1);evaluate(doc,nets,{drive},memory);
    drive.set("p0:3",1);const a=evaluate(doc,nets,{drive},memory);assert.equal(a.level("p0:5"),1);if(!toggle)assert.equal(a.level("p0:9"),0);
    assert.equal(evaluate(doc,nets,{drive},memory).level("p0:5"),1);
    drive.set("p0:3",0);evaluate(doc,nets,{drive},memory);drive.set("p0:3",1);const b=evaluate(doc,nets,{drive},memory);assert.equal(b.level("p0:5"),toggle?0:1);if(!toggle)assert.equal(b.level("p0:9"),1);
  }
});
test("SOLVER 2: unrelated indicators preserve solved divider and loaded output voltages",()=>{
  const doc=circuit(["arduino-uno-r3","resistor","resistor","rgb-led-cathode"],[["p0:5V","p1:1"],["p1:2","p2:1"],["p2:2","p0:GND_5"]]);doc.parts[1].props={value:"1k"};doc.parts[2].props={value:"1k"};const n=buildNets(doc),st=createEvaluator(doc,n).update().state;
  near(st.voltage("p1:2"),5*1000/2000.5);assert.ok(!st.warnings.some(w=>w.startsWith("not-modelled:divider:")));
  doc.wires=[{id:"w1",a:"p0:D2",b:"p1:1"},{id:"w2",a:"p1:2",b:"p0:GND_5"}];doc.parts[1].props={value:"100"};near(createEvaluator(doc,buildNets(doc)).update({drive:new Map([["p0:D2",1]])}).state.voltage("p0:D2"),4);
});
test("SOLVER 3: logic output load draws through upstream VCC and low output returns to GND",()=>{
  const doc=circuit(["arduino-uno-r3","74hc04","resistor","resistor"],[["p0:5V","p2:1"],["p2:2","p1:14"],["p0:GND_5","p1:7"],["p0:GND_5","p1:1"],["p1:2","p3:1"],["p3:2","p0:GND_5"]]);doc.parts[2].props={value:"100"};doc.parts[3].props={value:"100"};const n=buildNets(doc),dc=solveDC(doc,n),i=5/225.5;
  near(dc.branchCurrents["p0:5V"],-i);near(dc.branchCurrents.p2,i);near(dc.branchCurrents["p1:2"],-i);near(dc.nodeVoltages[n.net("p1:2")],i*100);
  doc.wires[3]={id:"w3",a:"p0:5V",b:"p1:1"};doc.wires[5]={id:"w5",a:"p3:2",b:"p0:5V"};const low=solveDC(doc,buildNets(doc));assert.ok(low.branchCurrents["p1:2"]!>0);
});
test("SOLVER 4: indicator, resistor-network and logic stress persists and damaged devices stop driving",()=>{
  for(const [type,branch,value,limit,unit] of [["rgb-led-cathode","R",.194,30,"mA"],["seg7-4-cathode","1.a",.1,30,"mA"],["led-bar-10","1",.1,30,"mA"],["resistor-network-up","R1",.1,.2,"W"],["74hc04",":2",.1,25,"mA"]] as const){
    const doc=circuit([type]),n=buildNets(doc),d=partDef(type)!,dc:DCResult={nodeVoltages:{},branchCurrents:{},parts:{p0:{voltage:5,current:1,power:1}},warnings:[],converged:true};
    for(const pin of d.pins)dc.nodeVoltages[n.net(`p0:${pin.id}`)]=pin.id==="1"?(type.startsWith("resistor-network")?5:2):0;
    dc.branchCurrents[`p0${branch.startsWith(":")?branch:"."+branch}`]=value;
    const stress=stresses(doc,n,dc).find(s=>s.key===(branch.startsWith(":")?`p0${branch}`:"p0"))!;assert.ok(stress.ratio>1);assert.equal(stress.damage.limit,limit);assert.equal(stress.damage.unit,unit);
    assert.equal(new FailureTracker().update(doc,n,dc,3),true);const restored=readCircuit(JSON.parse(JSON.stringify(doc)));assert.deepEqual(restored.damage,doc.damage);
    const after=solveDC(restored,buildNets(restored),{drive:new Map([["p0:2",1]])});assert.equal(after.branchCurrents[branch.startsWith(":")?`p0${branch}`:`p0.${branch}`],undefined);
  }
  const d=circuit(["led-matrix-8x8"]);assert.ok(solveDC(d,buildNets(d)).warnings.some(w=>w.startsWith("Model limit:")&&w.includes("ratings")));
});
test("SOLVER 5: RGB numbered pins and diodes match red 1, blue 3, green 4",()=>{
  for(const common of ["anode","cathode"]){const d=partDef(`rgb-led-${common}`)!;assert.deepEqual(d.pins.map(p=>p.label),["R","COM","B","G"]);for(const [key,pin] of [["R","1"],["B","3"],["G","4"]]){const diode=d.diodes!.find(b=>b.key===key)!;assert.equal(common==="anode"?diode.k:diode.a,pin);}}
});
test("SOLVER 6: all 1088AS intersections use numbered column anodes and row cathodes",()=>{
  const d=partDef("led-matrix-8x8")!,rows=[9,14,8,12,1,7,2,5],columns=[13,3,4,10,6,11,15,16];
  for(let r=0;r<8;r++)for(let c=0;c<8;c++){const b=d.diodes!.find(b=>b.key===`${r+1}.${c+1}`)!;assert.equal(b.a,String(columns[c]));assert.equal(b.k,String(rows[r]));}
});
const design:DesignOptions={type:"custom-review",name:"Package",generator:"QFP",pins:32,rows:2,pitch:.5,spacing:12,spacingY:10,body:[10,8],pad:[.3,.8]};
test("SOLVER 7: side lands rotate dimensions and overlapping copper is rejected",()=>{
  for(const generator of ["QFP","QFN"] as const){const p=generatePart({...design,generator}).physical!;assert.deepEqual(p.pins[0].pad,[.8,.3]);assert.deepEqual(p.pins[8].pad,[.3,.8]);assert.throws(()=>generatePart({...design,generator,pad:[.6,.8]}),/overlap/);}
});
test("SOLVER 8: body and opposing spans are independent, with explicit toe/heel allowances",()=>{
  const a=generatePart(design).physical!,b=generatePart({...design,spacing:14,toe:.2,heel:.1}).physical!;near(a.pins[16].x-a.pins[0].x,12);near(b.pins[16].x-b.pins[0].x,14.1);near(b.pins[0].pad![0],1.1);assert.deepEqual(a.body,b.body);near(a.pins[8].y-a.pins[24].y,10);
});
test("SOLVER 9: displayed dimension bounds convert with units; counts stay independent",()=>{
  for(const unit of ["mm","mil","inch"] as const){const [lo,hi]=dimensionBounds(unit);near(toMM(lo,unit),.001);near(toMM(hi,unit),500);assert.ok(20.32/(unit==="mil"?.0254:unit==="inch"?25.4:1)<hi);}
});
test("SOLVER 11: independently generated custom identifiers coexist in a library",()=>{
  const a=generatePart({...design,type:`custom-${crypto.randomUUID()}`}),b=generatePart({...design,type:`custom-${crypto.randomUUID()}`});assert.notEqual(a.type,b.type);assert.equal(importPartLibrary(exportPartLibrary([a,b])).length,2);
});
test("SOLVER 12: a library envelope requires an explicit parts array",()=>{
  for(const parts of [undefined,null,{},"",0])assert.throws(()=>importPartLibrary(JSON.stringify({format:"siliconbench-part-library",version:1,...(parts!==undefined?{parts}:{})})),/Invalid custom/);
  assert.deepEqual(importPartLibrary('{"format":"siliconbench-part-library","version":1,"parts":[]}'),[]);
});

class DesignNode {
  innerHTML="";value="";min="";max="";textContent="";disabled=false;className="";
  nodes=new Map<string,DesignNode>();children:DesignNode[]=[];
  oninput?:()=>void;onchange?:()=>void;onclick?:()=>void;onsubmit?:(event:{preventDefault():void})=>void;
  append(n:DesignNode){this.children.push(n);}
  querySelector(selector:string):DesignNode{
    if(!this.nodes.has(selector)){
      const n=new DesignNode(),key=selector.match(/^\[data-d="([^"]+)"\]$/)?.[1];
      if(key){const tag=this.innerHTML.match(new RegExp(`<input[^>]*data-d="${key}"[^>]*>`))?.[0];n.value=tag?.match(/value="([^"]*)"/)?.[1]??this.innerHTML.match(new RegExp(`<select[^>]*data-d="${key}"[^>]*><option value="([^"]*)"`))?.[1]??"";n.min=tag?.match(/min="([^"]*)"/)?.[1]??"";n.max=tag?.match(/max="([^"]*)"/)?.[1]??"";}
      this.nodes.set(selector,n);
    }
    return this.nodes.get(selector)!;
  }
  querySelectorAll(){return [];}
  addEventListener(){}setAttribute(){}showModal(){}close(){}remove(){}focus(){}
}
test("SOLVER 9/10: converted browser bounds and failed regeneration cannot save stale pins",()=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,"document"),root=new DesignNode(),saved:ReturnType<typeof generatePart>[]=[];
  Object.defineProperty(globalThis,"document",{configurable:true,value:{createElement:()=>new DesignNode()}});
  try{
    designPart(root as unknown as HTMLElement,"custom-dialog",p=>saved.push(p));const dialog=root.children[0],field=(key:string)=>dialog.querySelector(`[data-d="${key}"]`),submit=()=>dialog.querySelector("form").onsubmit!({preventDefault(){}});
    field("width").value="20.32";field("width").oninput!();field("unit").value="mil";field("unit").onchange!();near(Number(field("width").value),800);assert.ok(Number(field("width").max)>800);assert.equal(field("count").max,"128");
    field("count").value="9";field("count").oninput!();assert.equal(dialog.querySelector("[data-save]").disabled,true);
    field("name").value="Changed name";field("name").oninput!();assert.equal(dialog.querySelector("[data-save]").disabled,true);submit();assert.equal(saved.length,0);
    field("count").value="10";field("count").oninput!();submit();assert.equal(saved.length,1);assert.equal(saved[0].pins.length,10);assert.equal(saved[0].name,"Changed name");
  }finally{if(old)Object.defineProperty(globalThis,"document",old);else Reflect.deleteProperty(globalThis,"document");}
});
test("SOLVER 11: independent designer actions allocate distinct IDs through the actual library UI",async()=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,"document"),parts:ReturnType<typeof generatePart>[]=[];
  Object.defineProperty(globalThis,"document",{configurable:true,value:{createElement:()=>new DesignNode()}});
  try{
    for(let i=0;i<2;i++){
      const root=new DesignNode(),doc=emptyCircuit(),view={root,doc,snapshot(){},changed(){},refreshLibrary(){}};
      Reflect.get(CircuitView.prototype,"wireLibrary").call(view);await root.querySelector(".cv-lib").querySelector("[data-design]").onclick!();
      root.children[0].querySelector("form").onsubmit!({preventDefault(){}});parts.push(doc.customParts![0]);
    }
    assert.notEqual(parts[0].type,parts[1].type);assert.equal(importPartLibrary(exportPartLibrary(parts)).length,2);
  }finally{if(old)Object.defineProperty(globalThis,"document",old);else Reflect.deleteProperty(globalThis,"document");}
});
test("SOLVER 4: a directly powered RGB channel fails at its actual solved current",()=>{
  const doc=circuit(["arduino-uno-r3","rgb-led-cathode"],[["p0:5V","p1:1"],["p1:2","p0:GND_5"]]),n=buildNets(doc),dc=solveDC(doc,n);
  near(dc.branchCurrents["p1.R"],3/15.5);assert.equal(new FailureTracker().update(doc,n,dc,0),true);assert.ok(doc.damage?.p1);assert.deepEqual(readCircuit(JSON.parse(JSON.stringify(doc))).damage,doc.damage);
  const st=createEvaluator(doc,n).update().state;assert.equal(st.segments.get("p1")?.R,false);
});
test("SOLVER 3/4: logic supply loading reaches the upstream fuse and package limits",()=>{
  const doc=circuit(["arduino-uno-r3","74hc04","resistor","resistor","resistor"],[["p0:5V","p1:14"],["p0:GND_5","p1:7"],...["1","3","5"].map(pin=>["p0:GND_5",`p1:${pin}`] as [string,string]),...[2,3,4].flatMap((id,i)=>[[`p1:${2+i*2}`,`p${id}:1`],[`p${id}:2`,"p0:GND_5"]] as [string,string][])]);
  for(const p of doc.parts.slice(2))p.props={value:"1"};const n=buildNets(doc),dc=solveDC(doc,n),stress=stresses(doc,n,dc);
  assert.ok(-dc.branchCurrents["p0:5V"]!>.5);assert.ok(stress.find(s=>s.key==="p0:polyfuse")!.ratio>1);assert.ok(stress.find(s=>s.key==="p1")!.ratio>1);
  new FailureTracker().update(doc,n,dc,3);assert.ok(doc.damage?.["p0:polyfuse"]);assert.deepEqual(readCircuit(JSON.parse(JSON.stringify(doc))).damage,doc.damage);
});
test("SOLVER 4: safe channels do not reset an overloaded channel's dwell timer",()=>{
  const doc=circuit(["rgb-led-cathode"]),n=buildNets(doc),dc:DCResult={nodeVoltages:{},branchCurrents:{"p0.R":.04,"p0.G":0,"p0.B":0},parts:{},warnings:[],converged:true},tracker=new FailureTracker();
  assert.equal(tracker.update(doc,n,dc,1),false);assert.equal(tracker.update(doc,n,dc,1),true);assert.equal(doc.damage?.p0.limit,30);
});
test("review diagnostics and designer labels have Portuguese translations",()=>{
  const old=getLang();setLang("pt");try{
    for(const message of ["Model limit: PCB polygon complexity limit exceeded","Model limit: PCB connectivity complexity limit exceeded","Model limit: Copper connectivity could not be computed.","Model limit: PCB pad contours are missing","Model limit: Gerber drill apertures must be solid circles","Model limit: Gerber drill routing must use linear solid-circle apertures","Model limit: Gerber drawing with holed or macro apertures is not supported","Model limit: KiCad chamfered pads are not supported","Model limit: KiCad custom pad primitive is not supported","Model limit: Device currents use approximate DC models; temperature, pulse ratings and failure times are not modelled.","Model limit: Indicator absolute maximum ratings are unavailable; damage cannot be predicted.","Model limit: Logic output current limits are unavailable; only package power is checked.","Model limit: Logic-generated clock edges during settling are not modelled.","device rating (see part datasheet)","Copper pads overlap","Row / lead-centre span X","Opposing lead-centre span Y","Toe allowance","Heel allowance"])assert.notEqual(t(message),message);
  }finally{setLang(old);}
});
