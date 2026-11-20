import { assertPcb, checkPcbText, emptyPcb, indexPcbNets, pcbLayer, PCB_LIMITS, type PcbDocument, type PcbPoint, type PcbText } from "../core/pcb.ts";
import type { Importer } from "./types.ts";

type Graphic = { points: PcbPoint[]; width: number; level: number; closed: boolean; filled: boolean; copper: boolean };
type Stack = { level: number; size: PcbPoint; shape: string; rotation: number; drill: number; plated: boolean };
type Decal = { graphics: Graphic[]; terminals: {at:PcbPoint;number:string}[]; stacks: Map<number, Stack[]>; labels: {a:string[];label:string}[]; texts:{a:string[];label:string}[] };
const radians = Math.PI / 180;
const rotate = ([x,y]: PcbPoint, angle: number): PcbPoint => [x*Math.cos(angle*radians)-y*Math.sin(angle*radians),x*Math.sin(angle*radians)+y*Math.cos(angle*radians)];

/** PADS BASIC coordinates are database units (1/1,500,000 mm), independent of display UNITS. */
export function parsePadsAsc(text: string, name = "PCB"): PcbDocument {
  checkPcbText(text);
  if (!/^!PADS-(?:POWERPCB|LAYOUT)-/i.test(text)) throw Error("Not a PADS Layout ASCII board");
  const d = emptyPcb(name); d.yAxis = "up";
  const layers = new Map<string, PcbDocument["layers"][number]>();
  const layer = (name: string) => {
    let found = layers.get(name);
    if (!found) {
      if (layers.size >= 128) throw Error("PCB layer count limit exceeded");
      found = pcbLayer(d, name); layers.set(name, found);
    }
    return found;
  };
  const basic = /^!PADS-[^\r\n]*-BASIC-/i.test(text);
  const styled = /^!PADS-[^\r\n]*-V9\./i.test(text);
  const lines = text.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith("*REMARK*"));
  let cursor = 1, scale = basic ? 1/1500000 : .0254, seq = 0, points = 0, primitives = 0, maxLayer = 2;
  const warnings = new Set<string>();
  const warn = (s: string) => warnings.add(`Model limit: PADS ${s}`);
  const budget = (n = 1, p = 0) => { primitives += n; points += p; if(primitives>PCB_LIMITS.primitives || points>PCB_LIMITS.points)throw Error("PCB expanded PADS geometry limit exceeded"); };
  const number = (s: string | undefined) => { const n = Number(s); if(s === undefined || !Number.isFinite(n)) throw Error(`Invalid PADS numeric record near ${lines[cursor-1]?.slice(0,100)}`); return n; };
  const mm = (s: string | undefined) => { const n=number(s)*scale; if(Math.abs(n)>PCB_LIMITS.coordinate)throw Error("PCB coordinate limit exceeded"); return n; };
  const count = (s: string | undefined) => {const n=number(s);if(!Number.isInteger(n)||n<0||n>PCB_LIMITS.points)throw Error("Invalid PADS record count");return n;};
  const tokens = (s: string) => s.match(/"[^"]*"|\S+/g)?.map(s=>s.replace(/^"|"$/g,"")) ?? [];
  const next = () => { if(cursor>=lines.length || lines[cursor].startsWith("*"))throw Error("Truncated PADS record"); return tokens(lines[cursor++]); };
  const id = () => `pads${seq++}`;
  const level = (n: number, mirror = false, decal = false) => {
    if(decal && n===0)n=126;
    if(n===126||n===129)return mirror ? n===126?"B.SilkS":"F.SilkS" : n===126?"F.SilkS":"B.SilkS";
    if(n>=1 && n<=maxLayer)return (mirror ? maxLayer+1-n : n)===1 ? "F.Cu" : (mirror ? maxLayer+1-n : n)===maxLayer ? "B.Cu" : `In${n-1}.Cu`;
    return `PADS.${n}`;
  };
  const graphics = (n: number): Graphic[] => {
    const out: Graphic[]=[];
    for(let i=0;i<n;i++) {
      const a=next(), total=count(a[1]), width=mm(a[2]), layer=number(a[styled?4:3]);
      if(!["OPEN","CLOSED","COPCLS","COPOPN","CIRCLE","BASPNT","ARWLN1","ARWLN2","ARWHD1","ARWHD2","EXTLN1","EXTLN2","KPTCLS"].includes(a[0]))warn(`piece ${a[0]} is unsupported`);
      let pts:PcbPoint[]=[];
      budget(1,total);
      const vertices=Array.from({length:total},()=>next());
      for(let j=0;j<total;j++) {
        const p=vertices[j],start:PcbPoint=[mm(p[0]),mm(p[1])];pts.push(start);
        if(p.length>2 && number(p[3])!==0){
          const sweep=number(p[3])/10;if(Math.abs(sweep)>360)throw Error("Invalid PADS arc sweep");
          const end=vertices[(j+1)%total],b:PcbPoint=[mm(end[0]),mm(end[1])];
          let c:PcbPoint,rx:number,ry:number;
          if(p.length>=8){c=[(mm(p[4])+mm(p[6]))/2,(mm(p[5])+mm(p[7]))/2];rx=Math.abs(mm(p[6])-mm(p[4]))/2;ry=Math.abs(mm(p[7])-mm(p[5]))/2;}
          else {const dx=b[0]-start[0],dy=b[1]-start[1];c=[(start[0]+b[0])/2-dy/(2*Math.tan(sweep*radians/2)),(start[1]+b[1])/2+dx/(2*Math.tan(sweep*radians/2))];rx=ry=Math.hypot(start[0]-c[0],start[1]-c[1]);}
          const steps=Math.ceil(Math.abs(sweep)/2),angle=Math.atan2((start[1]-c[1])/ry,(start[0]-c[0])/rx);budget(0,steps);
          for(let k=1;k<steps;k++)pts.push([c[0]+rx*Math.cos(angle+sweep*radians*k/steps),c[1]+ry*Math.sin(angle+sweep*radians*k/steps)]);
        }
      }
      if(a[0]==="CIRCLE"&&pts.length===2){const c:PcbPoint=[(pts[0][0]+pts[1][0])/2,(pts[0][1]+pts[1][1])/2],r=Math.hypot(pts[0][0]-pts[1][0],pts[0][1]-pts[1][1])/2;budget(0,181);pts=Array.from({length:181},(_,i)=>[c[0]+r*Math.cos(i*2*radians),c[1]+r*Math.sin(i*2*radians)]);}
      out.push({points:pts,width,level:layer,closed:/CLS|CLOSED/.test(a[0]),filled:a[0]==="COPCLS",copper:/^COP/.test(a[0])});
    }
    return out;
  };
  const emit = (g:Graphic, transform:(p:PcbPoint)=>PcbPoint, mirror=false, decal=false, board=false, net?:string, component?:string) => {
    budget(1,g.points.length);
    const pts=g.points.map(transform), drawn=board?"Edge.Cuts":level(g.level,mirror,decal);
    // Plain 2D lines on an electrical level are documentation (connector shells, keep-outs), not copper.
    const l=!board&&decal&&!g.copper&&/\.Cu$/.test(drawn)?`${drawn.slice(0,-3)}.Doc`:drawn;
    if(g.closed && pts.length && (pts[0][0]!==pts.at(-1)![0]||pts[0][1]!==pts.at(-1)![1]))pts.push(pts[0]);
    layer(l).paths.push({id:id(),points:pts,width:g.width,closed:g.closed,filled:g.filled,net,...(component?{component}:{})});
    if(board)d.outline.push(pts);
  };
  const readLabel = () => { const a=next(); next(); const label=lines[cursor++]; if(label===undefined||label.startsWith("*"))throw Error("Truncated PADS text");return {a,label}; };
  const textFrom = (a:string[], text:string, offset=0):PcbText => ({at:[mm(a[offset]),mm(a[offset+1])],rotation:number(a[offset+2]),size:mm(a[offset+4]),text,hidden:offset===1&&a[0]!=="VALUE",anchor:(a[offset+7]?.toLowerCase()==="left"?"start":a[offset+7]?.toLowerCase()==="right"?"end":"middle")});
  const decals=new Map<string,Decal>(), types=new Map<string,string>(), vias=new Map<string,Stack[]>();
  const stackLines = (n:number):Stack[] => {
    const out:Stack[]=[];
    for(let i=0;i<n;i++) {
      const a=next(), shape=a[2], finger=/^[RO]F$/.test(shape);
      if(!["R","S","RF","OF"].includes(shape))warn(`pad shape ${shape} is unsupported`);
      if(finger && number(a[5]??"0")!==0)warn("offset finger pads are unsupported");
      const plating=a.findIndex((s,i)=>i>2&&(s==="P"||s==="N")), drillIndex=plating>0?plating-1:finger?(styled?7:6):styled&&a.length>4?4:3;
      const diameter=mm(a[1]), drill=mm(a[drillIndex]??"0");
      out.push({level:number(a[0]),size:[finger?mm(a[4]):diameter,diameter],rotation:finger?number(a[3]):0,shape:shape==="R"?"circle":shape==="OF"?"oblong":"rect",drill,plated:a[plating]!=="N"});
    }
    return out;
  };
  let section="", net:string|undefined, prev:{at:PcbPoint;layer:number}|undefined;
  const viaLocations=new Set<string>();
  const pinNets = new Map<string, string>();
  while(cursor<lines.length) {
    const line=lines[cursor];
    if(line.startsWith("*")) {
      const a=tokens(line), tag=a[0];cursor++;
      if(tag==="*SIGNAL*"){net=a[1];prev=undefined;continue;}
      section=tag;prev=undefined;
      if(!["*PCB*","*TEXT*","*LINES*","*VIA*","*PARTDECAL*","*PARTTYPE*","*PART*","*ROUTE*","*ROUTES*","*END*","*REUSE*","*MISC*","*TESTPOINT*"].includes(tag))warn(`section ${tag} is unsupported`);
      continue;
    }
    const a=next();
    if(section==="*PCB*"){
      if(a[0]==="UNITS"&&!basic)scale=number(a[1])===1?1:number(a[1])===2?25.4:.0254;
      if(a[0]==="MAXIMUMLAYER"){maxLayer=count(a[1]);if(maxLayer<2||maxLayer>64)throw Error("PCB layer count limit exceeded");}
    } else if(section==="*TEXT*"){
      next();const value=lines[cursor++];if(value===undefined||value.startsWith("*"))throw Error("Truncated PADS text");
      budget();layer(level(number(a[3]))).texts.push(textFrom(a,value));
    } else if(section==="*LINES*"){
      const origin:PcbPoint=[mm(a[2]),mm(a[3])];
      for(const g of graphics(count(a[4])))emit(g,p=>[p[0]+origin[0],p[1]+origin[1]],false,false,a[1]==="BOARD",a[1]==="COPPER"?a[styled?6:5]:undefined);
      if(a[1]!=="COPPER")for(let j=0;j<count(a[5]??"0");j++){const t=readLabel(),v=textFrom(t.a,t.label);v.at=[v.at[0]+origin[0],v.at[1]+origin[1]];layer(level(number(t.a[3]))).texts.push(v);}
      if(styled&&a[6]==="1"){const t=readLabel(),v=textFrom(t.a,t.label);v.at=[v.at[0]+origin[0],v.at[1]+origin[1]];layer(level(number(t.a[3]))).texts.push(v);}
    } else if(section==="*VIA*"){
      const drill=mm(a[1]), stack=stackLines(count(a[2]));stack.forEach(s=>s.drill=drill);vias.set(a[0],stack);
    } else if(section==="*PARTDECAL*"){
      const g=graphics(count(a[4])),ts=count(a[5]),stacks=count(a[6]),texts=count(a[7]??"0"),labels=count(a[8]??"0");
      const freeTexts=[];for(let j=0;j<texts;j++)freeTexts.push(readLabel());
      const defaultLabels=[];for(let j=0;j<labels;j++)defaultLabels.push(readLabel());
      const terminals:{at:PcbPoint;number:string}[]=[];
      for(let j=0;j<ts;j++){const t=next();if(!t[0].startsWith("T"))throw Error("Invalid PADS terminal");terminals.push({at:[mm(t[0].slice(1)),mm(t[1])],number:t[5]??String(j+1)});}
      const pads=new Map<number,Stack[]>();
      for(let j=0;j<stacks;j++){const s=next();if(s[0]!=="PAD")throw Error("Invalid PADS pad stack");pads.set(count(s[1]),stackLines(count(s[2])));}
      decals.set(a[0],{graphics:g,terminals,stacks:pads,labels:defaultLabels,texts:freeTexts});
    } else if(section==="*PARTTYPE*"){
      if(a.length>=9 && ["I","M"].includes(a[2]))types.set(a[0],a[1].split(":")[0]);
    } else if(section==="*PART*"){
      const ref=a[0],footprint=types.get(a[1])??a[1],decal=decals.get(footprint),position:PcbPoint=[mm(a[2]),mm(a[3])],rotation=number(a[4]),mirror=a[6]==="M",pins:string[]=[];
      if(!decal)throw Error(`Model limit: PADS missing decal ${footprint}`);
      // PADS places a mirrored (bottom) decal by rotating it, then mirroring about the part's Y axis.
      const transform=(p:PcbPoint):PcbPoint=>{const q=rotate(p,rotation);return [position[0]+(mirror?-q[0]:q[0]),position[1]+q[1]];};
      const angle=(a:number)=>mirror?-(rotation+a):rotation+a;
      const part:typeof d.parts[number]={ref,value:a[1],footprint,position,rotation,side:mirror?"bottom":"top",pins};
      const labels=new Map(decal.labels.map(l=>[l.label,l]));
      for(let j=0;j<count(a[11]??"0");j++){const l=readLabel();labels.set(l.label,l);}
      for(const label of labels.values()){
        budget();
        const t=textFrom(label.a,label.label,1);t.at=transform(t.at);t.rotation=angle(t.rotation);
        const l=level(number(label.a[4]),mirror),reference=label.label==="Ref.Des.";
        t.text=reference?ref:a[1];t.role=reference?"reference":"value";t.part=ref;t.hidden=t.hidden||!l.endsWith("SilkS");
        if(reference)part.referenceText={...t,layer:l};else part.valueText={...t,layer:l};
        layer(l).texts.push(t);
      }
      budget();d.parts.push(part);
      for(const g of decal.graphics)emit(g,transform,mirror,true,false,undefined,ref);
      for(const label of decal.texts){budget();const t=textFrom(label.a,label.label);t.at=transform(t.at);t.rotation=angle(t.rotation);layer(level(number(label.a[3]),mirror,true)).texts.push(t);}
      decal.terminals.forEach((t,j)=>{
        const stacks=decal.stacks.get(j+1)??decal.stacks.get(0);if(!stacks){warn(`missing pad stack for ${ref}.${j+1}`);return;}
        const top=stacks.find(s=>s.level===-2)??stacks[0],at=transform(t.at);
        const copper=top.drill?Array.from({length:maxLayer},(_,i)=>level(i+1)): [mirror?"B.Cu":"F.Cu"];
        const pid=id();budget();copper.forEach(l=>layer(l));
        if(top.size[0]>0&&top.size[1]>0){d.pads.push({id:pid,number:t.number,part:ref,at,size:top.size,rotation:angle(top.rotation),shape:top.shape,layers:copper});pins.push(pid);}
        if(top.drill){budget();d.drills.push({id:id(),at,diameter:top.drill,plated:top.plated});}
        if(stacks.some(s=>s.size[0]>0&&(s.size[0]!==top.size[0]||s.size[1]!==top.size[1])))warn("different pad shapes on individual copper layers are unsupported");
      });
    } else if(section==="*ROUTE*"||section==="*ROUTES*"){
      if(!/^[+-]?[\d.]+$/.test(a[0])){
        // Route headers name both connected terminals, including unrouted connections.
        if(net) for(const endpoint of a) if(/^.+\.[^.]+$/.test(endpoint)) pinNets.set(endpoint,net);
        prev=undefined;continue;
      }
      const at:PcbPoint=[mm(a[0]),mm(a[1])],routeLayer=number(a[2]),width=mm(a[3]);
      if(prev && prev.layer>=1 && prev.layer<=maxLayer){budget(1,2);layer(level(prev.layer)).paths.push({id:id(),points:[prev.at,at],width,net});}
      const v=vias.get(a[5]),key=at.join();
      if(v&&!viaLocations.has(key)){viaLocations.add(key);const s=v.find(s=>s.level===-2)??v[0],ls=Array.from({length:maxLayer},(_,i)=>level(i+1));ls.forEach(l=>layer(l));budget(2);d.vias.push({id:id(),at,diameter:s.size[0],drill:s.drill,layers:ls,net});d.drills.push({id:id(),at,diameter:s.drill,plated:true});}
      if(a[5]==="CW"||a[5]==="CCW")warn("route arcs are unsupported; chord retained");
      if(a.includes("TEARDROP"))warn("route teardrops are unsupported");
      prev={at,layer:routeLayer};
    }
  }
  for(const pad of d.pads) pad.net=pinNets.get(`${pad.part}.${pad.number}`);
  d.warnings=[...warnings];indexPcbNets(d);return assertPcb(d);
}

export const padsAscImporter: Importer = {
  id:"pads-asc",label:"PADS Layout ASCII",extensions:[".asc"],status:"ready",
  notes:"PADS PowerPCB/Layout ASCII; unsupported geometry is reported as model limits.",
  async import(file){return {kind:"pcb-document",document:parsePadsAsc(new TextDecoder().decode(file.data),file.name)};}
};
