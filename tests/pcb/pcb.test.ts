import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyPcb, assertPcb, validatePcbDocument, pcbLayer, indexPcbNets, groupBom, convertDistance, PCB_LIMITS } from "../../src/core/pcb.ts";
import { parseKicadDocument } from "../../src/importers/kicad-pcb.ts";
import { parseEagleDocument } from "../../src/importers/eagle-brd.ts";
import { detectPcbLayer, parseGerber, parseExcellon, importFabrication, unzipFabrication, pcbZipCrc } from "../../src/importers/gerber.ts";
import { macroExpression, expandMacro } from "../../src/importers/gerber-macro.ts";
import { importerFor } from "../../src/importers/index.ts";
import { highlightedNet, inferCopperConnectivity, SpatialIndex, pcbPrimitives, hitPrimitive } from "../../src/ui/pcb-view/geometry.ts";
import { pcbToBoard, importedCircuitPart } from "../../src/ui/pcb-view/packages.ts";
import { validateBoard } from "../../src/core/board.ts";
import { t, setLang } from "../../src/ui/i18n.ts";
import { PCB_SCOPE } from "../../src/ui/pcb-view/translations.ts";
const enc=new TextEncoder();
const source=(name:string,text:string)=>({
  name,data:enc.encode(text).buffer as ArrayBuffer
});
const header="%FSLAX24Y24*%%MOMM*%%ADD10C,0.5*%D10*";
test("PCB Gerber draws, modal moves/flashes, clockwise and counterclockwise arcs, regions and repeated geometry",()=>{
  const d=parseGerber(header+"X000000Y000000D02*X100000Y000000D01*G75*G03X100000Y100000I000000J050000D01*G02X100000Y000000I000000J-050000D01*G01*%SRX2Y2I20J20*%X050000Y050000D03*%SR*%G36*X200000Y200000D02*X250000Y200000D01*X250000Y250000D01*X200000Y250000D01*X200000Y200000D01*G37*M02*","test.GTL");
  assert.equal(d.layers[0].id,"F.Cu");
  assert.equal(d.pads.length,4);
  assert.deepEqual(d.pads.map(p=>p.at),[[5,5],[5,25],[25,5],[25,25]]);
  const paths=d.layers[0].paths;
  assert.equal(paths.length,8);
  assert.deepEqual(paths[0].points,[[0,0],[10,0]]);
  assert.ok(paths[1].points.length>10);
  assert.ok(paths[2].points.length>10);
  assert.equal(paths.at(-1)?.filled,true);
  assert.deepEqual(validatePcbDocument(d),[]);
});
test("PCB Gerber X2 file, aperture and object attributes identify nets, components, pins and layers",()=>{
  const text="%TF.FileFunction,Copper,L3,Inr*%%TA.AperFunction,ComponentPad*%"+header+"%TO.N,GND*%%TO.C,J1*%%TO.P,J1,1*%X10000Y20000D03*%TD*%X30000Y20000D03*M02*",d=parseGerber(text,"unknown.gbr");
  assert.equal(d.layers[0].id,"In2.Cu");
  assert.equal(d.layers[0].attributes?.FileFunction,"Copper,L3,Inr");
  assert.equal(d.pads[0].net,"GND");
  assert.equal(d.pads[0].part,"J1");
  assert.equal(d.pads[0].number,"1");
  assert.equal(d.pads[0].apertureFunction,"ComponentPad");
  assert.equal(d.pads[1].net,undefined);
  assert.equal(d.parts[0].ref,"J1");
  assert.ok(highlightedNet(d,d.pads[0].id).has(d.layers[0].paths[0].id));
});
test("PCB layer names cover KiCad, Eagle/Fusion and Altium fabrication exports",()=>{
  const names:Record<string,string>={
    "board-F_Cu.gbr":"F.Cu","board-B_Cu.gbr":"B.Cu","board-In1_Cu.gbr":"In1.Cu","board-F_SilkS.gbr":"F.SilkS","board-B_Mask.gbr":"B.Mask","board.GTL":"F.Cu","board.GBL":"B.Cu","board.GTO":"F.SilkS","board.GTS":"F.Mask","board.GKO":"Edge.Cuts","board.G1":"In1.Cu","board.G2":"In2.Cu","board.TXT":"Drill","board.DRL":"Drill","board.tPlace.gbr":"F.SilkS","board.bStop.gbr":"B.Mask"
  };
  for(const [name,id] of Object.entries(names))assert.equal(detectPcbLayer(name),id,name);
  assert.equal(detectPcbLayer("wrong.gbl","Legend,Top"),"F.SilkS");
  assert.equal(importerFor("board.brd")?.status,"ready");
  assert.equal(importerFor("fab.zip")?.status,"ready");
});
test("PCB Gerber units, trailing zeros, incremental coordinates, polygon/oval/rectangle apertures and polarity",()=>{
  const inch=parseGerber("%FSTAX24Y24*%%MOIN*%%ADD10R,0.1X0.2*%D10*X001Y002D03*G91*X001Y00D03*M02*","x.gbl");
  assert.deepEqual(inch.pads[0].at,[2.54,5.08]);
  assert.deepEqual(inch.pads[1].at,[5.08,5.08]);
  assert.equal(inch.pads[0].size[1],5.08);
  const d=parseGerber("%FSLAX24Y24*%%MOMM*%%ADD10O,2X1*%%ADD11P,2X6X30*%D10*X0Y0D03*X20000Y0D01*D11*X40000Y0D03*%LPC*%X60000Y0D03*M02*","x.gtl");
  assert.equal(d.pads.length,2);
  assert.equal(d.layers[0].paths.at(-1)?.polarity,"clear");
  assert.ok(d.layers[0].paths[1].filled);
});
test("PCB Gerber multi-contour regions union independent fills and single-quadrant arcs",()=>{
  const d=parseGerber(header+"G36*X0Y0D02*X100000Y0D01*X100000Y100000D01*X0Y100000D01*X0Y0D01*X40000Y40000D02*X60000Y40000D01*X60000Y60000D01*X40000Y60000D01*X40000Y40000D01*G37*M02*","x.gtl");
  const p=pcbPrimitives(d)[0];
  assert.equal(d.layers[0].paths.length,2);
  assert.equal(hitPrimitive(p,[1,1]),true);
  assert.equal(hitPrimitive(p,[5,5]),true);
  const arc=parseGerber(header+"X10000Y0D02*G74*G03X0Y10000I10000J0D01*M02*","x.gtl");
  assert.ok(arc.layers[0].paths[0].points.every(p=>p[0]>=-1e-8&&p[1]>=-1e-8));
});
test("PCB Gerber aperture macros use bounded arithmetic and retain clear geometry",()=>{
  assert.equal(macroExpression("($1+2)x3/2",new Map([[1,4]])),9);
  assert.throws(()=>macroExpression("process.exit()",new Map()),/Invalid/);
  assert.throws(()=>macroExpression("1/0",new Map()),/Invalid/);
  const shapes=expandMacro(["$2=$1/2","1,1,$1,0,0","1,0,$2,0,0","20,1,0.2,-1,0,1,0,0","21,1,1,2,0,0,45","5,1,6,0,0,2,30"],[2],1);
  assert.equal(shapes.length,5);
  assert.equal(shapes[1].clear,true);
  const d=parseGerber("%FSLAX24Y24*%%MOMM*%%AMRING*1,1,$1,0,0*1,0,$1/2,0,0*%%ADD10RING,2*%D10*X10000Y10000D03*M02*","x.gtl");
  assert.ok(d.layers[0].paths.every(p=>p.polarity==="dark"));
  assert.equal(pcbPrimitives(d).some(p=>hitPrimitive(p,[1,1])),false);
});
test("PCB Excellon tools, hits, slots, routing, repeats and unit formats",()=>{
  const d=parseExcellon("M48\nMETRIC,LZ,000.000\nT01C0.8\n%\nT01\nX001000Y002000\nR2X001000Y000000\nX004000Y002000G85X006000Y002000\nG00X008000Y002000\nM15\nG01X009000Y002000\nM16\nM30","board.drl");
  assert.equal(d.drills.length,5);
  assert.deepEqual(d.drills[0].at,[1,2]);
  assert.deepEqual(d.drills[3].end,[6,2]);
  assert.deepEqual(d.drills[4].end,[9,2]);
  assert.equal(d.drills[0].diameter,0.8);
  const inch=parseExcellon("M48\nINCH,TZ,00.0000\nT1C0.04\n%\nT1\nX001Y002\nM30","board-NPTH.TXT");
  assert.deepEqual(inch.drills[0].at,[0.00254,0.00508]);
  assert.equal(inch.drills[0].diameter,1.016);
  assert.equal(inch.drills[0].plated,false);
});
const kicad=`(kicad_pcb (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user)) (net 1 "GND") (net 2 "+5V") (gr_rect (start 0 0) (end 30 20) (layer "Edge.Cuts")) (gr_rect (start 2 2) (end 4 4) (layer "Edge.Cuts")) (gr_line (start 1 1) (end 2 1) (layer "F.SilkS") (stroke (width 0.2))) (gr_text "test" (at 5 5) (layer "F.SilkS")) (segment (start 10 10) (end 20 10) (width 0.2) (layer "In1.Cu") (net 1)) (arc (start 20 10) (mid 21 11) (end 20 12) (width 0.2) (layer "B.Cu") (net 1)) (via (at 20 10) (size 1) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1)) (zone (net 1) (layer "In1.Cu") (polygon (pts (xy 5 5) (xy 25 5) (xy 25 15) (xy 5 15)))) (footprint "Connector:PinHeader" (at 10 10 90) (layer "F.Cu") (property "Reference" "J1") (property "Value" "POWER") (fp_line (start 0 0) (end 1 1) (layer "F.SilkS")) (fp_text reference "J1" (at 0 1) (layer "F.SilkS")) (pad "1" thru_hole circle (at 0 0 90) (size 2 2) (drill 0.8) (layers "*.Cu") (net 1 "GND")) (pad "2" smd rect (at 2.54 0 90) (size 1 1) (layers "F.Cu") (net 2 "+5V"))))`;
test("PCB KiCad retains inner copper, vias, pad nets, zones, all silkscreen, parts and outline cutouts",()=>{
  const d=parseKicadDocument(kicad);
  assert.equal(d.outline.length,2);
  assert.equal(d.vias.length,1);
  assert.deepEqual(d.vias[0].layers,["F.Cu","In1.Cu","B.Cu"]);
  assert.equal(d.pads[0].layers.length,3);
  assert.equal(d.pads[0].net,"GND");
  assert.equal(d.layers.find(l=>l.id==="In1.Cu")?.paths.length,2);
  assert.equal(d.layers.find(l=>l.id==="F.SilkS")?.paths.length,2);
  assert.equal(d.layers.find(l=>l.id==="F.SilkS")?.texts.length,2);
  assert.equal(d.parts[0].footprint,"Connector:PinHeader");
  assert.ok(highlightedNet(d,d.pads[0].id).has(d.vias[0].id));
});
const eagle=`<eagle><drawing><layers><layer number="1" name="Top"/><layer number="2" name="Inner"/><layer number="16" name="Bottom"/></layers><board><plain><wire x1="0" y1="0" x2="30" y2="0" width="0" layer="20"/><text x="1" y="1" size="1" layer="21">HELLO</text></plain><libraries><library name="L"><packages><package name="HEADER"><pad name="1" x="0" y="0" drill="0.8" diameter="1.6"/><smd name="2" x="2.54" y="0" dx="1" dy="1" layer="1"/><wire x1="0" y1="0" x2="1" y2="1" width="0.1" layer="21"/></package></packages></library></libraries><elements><element name="CN1" value="POWER" library="L" package="HEADER" x="10" y="10" rot="MR90"/></elements><signals><signal name="GND"><contactref element="CN1" pad="1"/><wire x1="10" y1="10" x2="20" y2="10" width="0.2" layer="2" curve="90"/><via x="20" y="10" extent="1-16" drill="0.4" diameter="0.8"/><polygon width="0.2" layer="1"><vertex x="1" y="1"/><vertex x="2" y="1"/><vertex x="2" y="2"/></polygon></signal></signals></board></drawing></eagle>`;
test("PCB Eagle shares XML parser with converter and retains pad net, curved inner copper, polygon and mirrored part",()=>{
  const d=parseEagleDocument(eagle);
  assert.equal(d.parts[0].side,"bottom");
  assert.equal(d.pads[0].net,"GND");
  assert.deepEqual(d.pads[1].at,[10,7.46]);
  assert.equal(d.vias.length,1);
  assert.equal(d.vias[0].net,"GND");
  assert.ok(d.layers.find(l=>l.id==="In1.Cu")!.paths[0].points.length>2);
  assert.equal(d.layers.find(l=>l.id==="F.SilkS")?.texts[0].text,"HELLO");
  assert.throws(()=>parseEagleDocument("<eagle><board></eagle>"),/Malformed/);
});

test("PCB Eagle uses the physical copper stack and retains empty inner layers referenced by pads and vias",()=>{
  const table=Array.from({length:160},(_,i)=>`<layer number="${i+1}" name="Layer${i+1}"/>`).join("");
  const sample=eagle.replace(/<layers>.*?<\/layers>/,`<layers>${table}</layers>`);
  for(const [setup,expected] of [["(1*16)",["F.Cu","B.Cu"]],["(1*2*15*16)",["F.Cu","In1.Cu","In14.Cu","B.Cu"]]] as const){
    const text=sample.replace('<board>',`<board><designrules><param name="layerSetup" value="${setup}"/></designrules>`)
      .replace('width="0.2" layer="2"','width="0.2" layer="1"');
    const d=parseEagleDocument(text);
    assert.deepEqual(d.layers.filter(l=>l.kind==="copper").map(l=>l.id),expected);
    assert.deepEqual(d.pads[0].layers,expected);
    assert.deepEqual(d.vias[0].layers,expected);
    assert.equal(assertPcb(d),d);
    d.pads[0].layers.push("missing-layer");
    assert.throws(()=>assertPcb(d),/Invalid PCB pad/);
  }
});

const pcbSamples=process.env.SB_PCB_SAMPLES;
test("PCB real sample imports",{skip:!pcbSamples},async t=>{
  const samples=[
    {file:"A00005-cad-files/NanoV3.3.brd",parts:33,nets:43,pads:167,copper:2,vias:43,drills:85,outline:1},
    {file:"A000066-cad-files/UNO-TH_Rev3e.brd",parts:116,nets:62,pads:308,copper:2,vias:82,drills:179,outline:1},
    {file:"A000067-cad-files/MEGA2560_Rev3e.brd",parts:66,nets:112,pads:392,copper:2,vias:152,drills:277,outline:1},
    {file:"icebreaker-v1.0e.kicad_pcb",parts:192,nets:126,pads:558,copper:4,vias:157,drills:325,outline:6}
  ];
  for(const sample of samples)await t.test(sample.file,()=>{
    const text=readFileSync(join(pcbSamples!,sample.file),"utf8");
    const d=(sample.file.endsWith(".brd")?parseEagleDocument:parseKicadDocument)(text);
    assert.equal(assertPcb(d),d);
    assert.equal(d.parts.length,sample.parts);
    assert.equal(Object.keys(d.nets).length,sample.nets);
    assert.equal(d.pads.length,sample.pads);
    assert.equal(d.layers.filter(l=>l.kind==="copper").length,sample.copper);
    assert.equal(d.vias.length,sample.vias);
    assert.equal(d.drills.length,sample.drills);
    assert.equal(d.outline.length,sample.outline);
    assert.ok(d.parts.some(p=>p.pins.length>0));
    assert.ok(d.pads.some(p=>p.net));
    for(const p of [...d.pads,...d.vias])assert.ok(p.layers.length>0);
    for(const contour of d.outline){
      assert.ok(contour.length>=4);
      assert.ok(Math.hypot(contour[0][0]-contour.at(-1)![0],contour[0][1]-contour.at(-1)![1])<0.01);
    }
  });
});
test("PCB geometry connectivity crosses tracks, joins copper via barrels and isolates layers and clearances",()=>{
  const d=emptyPcb();
  pcbLayer(d,"F.Cu").paths.push({
    id:"a",points:[[0,0],[10,0]],width:0.2
  },{
    id:"b",points:[[5,-2],[5,2]],width:0.2
  },{
    id:"isolated",points:[[20,0],[21,0]],width:0.2
  });
  pcbLayer(d,"B.Cu").paths.push({
    id:"c",points:[[5,0],[7,0]],width:0.2
  },{
    id:"other",points:[[0,0],[1,0]],width:0.2
  });
  d.vias.push({
    id:"via",at:[5,0],diameter:1,drill:0.4,layers:["F.Cu","B.Cu"]
  });
  const groups=inferCopperConnectivity(d),ids=highlightedNet(d,"a",groups);
  for(const id of ["a","b","via","c"])assert.ok(ids.has(id));
  assert.ok(!ids.has("other"));
  assert.ok(!ids.has("isolated"));
  assertPcb(d);
});
test("PCB BOM groups by value, footprint and side; mm, mil and inch conversions remain exact",()=>{
  const d=emptyPcb();
  for(const [ref,side]of [["R10","top"],["R2","top"],["R1","bottom"]] as const)d.parts.push({
    ref,value:"10k",footprint:"0603",side,position:[0,0],rotation:0,pins:[]
  });
  const bom=groupBom(d);
  assert.equal(bom.length,2);
  assert.equal(bom[0].quantity,2);
  assert.deepEqual(bom[0].refs,["R2","R10"]);
  assert.equal(convertDistance(25.4,"inch"),1);
  assert.equal(convertDistance(25.4,"mil"),1000);
  assert.equal(convertDistance(25.4,"mm"),25.4);
});
test("PCB package retains complete document and exports connector pins with power/ground metadata",()=>{
  const d=parseKicadDocument(kicad,"Controller"),b=pcbToBoard(d),part=importedCircuitPart(b);
  assert.equal(b.pcbDocument,d);
  assert.deepEqual(validateBoard(b.def),[]);
  assert.equal(part.pins.length,2);
  assert.equal(part.pins[0].kind,"ground");
  assert.equal(part.pins[1].kind,"power");
  assert.equal(part.role,"board");
  assert.equal(part.simulation,"placement only");
  assert.equal(JSON.parse(JSON.stringify(b)).pcbDocument.layers.length,d.layers.length);
});
test("PCB spatial index queries tens of thousands of primitives without losing long crossing tracks",()=>{
  const d=emptyPcb(),l=pcbLayer(d,"F.Cu");
  for(let i=0;i<30000;i++)l.paths.push({
    id:`p${i}`,points:[[i,0],[i,1]],width:0.1
  });
  l.paths.push({
    id:"long",points:[[0,0.5],[30000,0.5]],width:0.1
  });
  const index=new SpatialIndex(pcbPrimitives(d)),hits=index.query([14999.9,0.4,15000.1,0.6]);
  assert.equal(hits.length,2);
  assert.ok(hits.some(p=>p.id==="long"));
});
test("PCB untrusted inputs bound bytes, nesting, coordinates, SR, drill repeats and invalid schemas",async()=>{
  assert.throws(()=>parseKicadDocument("(".repeat(200)),/limit/);
  assert.throws(()=>parseGerber(header+"%SRX999999Y999999I1J1*%X0Y0D03*","x.gtl"),/limit/);
  assert.throws(()=>parseExcellon("M48\nMETRIC\nT1C1\nT1\nR999999X1Y1"),/limit/);
  const d=emptyPcb();
  d.pads.push({
    id:"bad",number:"1",at:[Infinity,0],size:[1,1],rotation:0,shape:"rect",layers:[]
  });
  assert.match(validatePcbDocument(d).join(""),/coordinate/);
  await assert.rejects(importFabrication(Array.from({
    length:129
  },()=>source("x.gtl",""))),/limit/);
  await assert.rejects(importFabrication([{
    name:"x.gtl",data:new ArrayBuffer(PCB_LIMITS.bytes+1)
  }]),/size/);
});
function zipFile(name:string,text:string,method:number){
  const data=Buffer.from(text),compressed=method===8?deflateRawSync(data):data,n=Buffer.from(name),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(method,8);
  local.writeUInt32LE(pcbZipCrc(data),14);
  local.writeUInt32LE(compressed.length,18);
  local.writeUInt32LE(data.length,22);
  local.writeUInt16LE(n.length,26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(method,10);
  central.writeUInt32LE(pcbZipCrc(data),16);
  central.writeUInt32LE(compressed.length,20);
  central.writeUInt32LE(data.length,24);
  central.writeUInt16LE(n.length,28);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1,8);
  end.writeUInt16LE(1,10);
  end.writeUInt32LE(46+n.length,12);
  end.writeUInt32LE(30+n.length+compressed.length,16);
  const b=Buffer.concat([local,n,compressed,central,n,end]);
  return {
    name:"fab.zip",data:b.buffer.slice(b.byteOffset,b.byteOffset+b.length) as ArrayBuffer
  };
}
test("PCB fabrication imports multiple files and stored/deflate ZIPs without downloads",async()=>{
  const files=[source("board.GTL",header+"X0Y0D03*M02*"),source("board.GBL",header+"X10000Y0D03*M02*"),source("board.DRL","M48\nMETRIC\nT1C1\nT1\nX0Y0\nM30")],d=await importFabrication(files);
  assert.equal(d.pads.length,2);
  assert.equal(d.drills.length,1);
  for(const method of [0,8]){
    const zip=zipFile("fab/board.GTL",header+"X0Y0D03*M02*",method),unzipped=await unzipFabrication(zip);
    assert.equal(unzipped[0].name,"board.GTL");
    assert.equal((await importFabrication([zip])).pads.length,1);
  }
  await assert.rejects(unzipFabrication(source("bad.zip","bad")),/Invalid/);
});
test("PCB net names that match object properties remain safe and new scope strings have Brazilian Portuguese translations",()=>{
  const d=emptyPcb();
  pcbLayer(d,"F.Cu").paths.push({
    id:"x",points:[[0,0],[1,0]],width:1,net:"__proto__"
  });
  indexPcbNets(d);
  assert.deepEqual(d.nets["__proto__"],["x"]);
  setLang("pt");
  assert.notEqual(t(PCB_SCOPE),PCB_SCOPE);assert.ok(t(PCB_SCOPE).includes("l\u00f3gica"));
  for(const key of ["Imported PCBs","Save as board package","Search parts","Layer stack","Copper connectivity could not be computed."])assert.notEqual(t(key),key);
  setLang("en");
});
test("PCB downloaded board packages reimport safely and connector pins are valid Circuit endpoints",async()=>{
  const d=parseKicadDocument(kicad),board=pcbToBoard(d),result=await importerFor("saved.board.json")!.import(source("saved.board.json",JSON.stringify(board)));
  assert.equal(result.kind,"board-package");
  if(result.kind!=="board-package")return;
  assert.equal(result.board.def.id,board.def.id);
  assert.deepEqual(result.board.pcbDocument,JSON.parse(JSON.stringify(d)));
  const part=importedCircuitPart(board),{
    emptyCircuit,readCircuit,validEndpoint
  }
  =await import("../../src/circuit/model.ts"),doc=emptyCircuit();
  doc.parts.push({
    id:"import1",type:part.type,x:0,y:0
  });
  const loaded=readCircuit(doc,[part]);
  assert.ok(validEndpoint(loaded,"import1:J1.1",[part]));
  assert.ok(validEndpoint(loaded,"import1:J1.2",[part]));
});
test("PCB fabrication plated drill barrels bridge copper layers; non-plated holes do not",async()=>{
  const files=[source("b.GTL",header+"X0Y0D03*M02*"),source("b.GBL",header+"X0Y0D03*M02*"),source("b.drl","M48\nMETRIC\nT1C0.2\nT1\nX0Y0\nM30")],d=await importFabrication(files),groups=inferCopperConnectivity(d);
  assert.equal(groups[d.layers[0].paths[0].id],groups[d.layers[1].paths[0].id]);
  d.drills[0].plated=false;
  const isolated=inferCopperConnectivity(d);
  assert.notEqual(isolated[d.layers[0].paths[0].id],isolated[d.layers[1].paths[0].id]);
});

test("PCB repeated flashes retain their own geometry links and later dark copper restores earlier clear polarity",()=>{
  const d=parseGerber(header+"%SRX2Y1I10J0*%X0Y0D03*%SR*%M02*","b.gtl");
  const groups=inferCopperConnectivity(d);
  assert.notEqual(groups[d.pads[0].id],groups[d.pads[1].id]);
  const copper=emptyPcb(),l=pcbLayer(copper,"F.Cu");
  l.paths.push({id:"a",points:[[0,0],[2,0]],width:0.2},{id:"clear",points:[[-1,-1],[3,-1],[3,1],[-1,1],[-1,-1]],width:0,filled:true,polarity:"clear"},{id:"restore",points:[[0,0],[2,0]],width:0.2},{id:"b",points:[[1,0],[1,2]],width:0.2});
  const inferred=inferCopperConnectivity(copper);
  assert.equal(inferred.restore,inferred.b);
});
