import { stitchPcbOutline, assertPcb, checkPcbText, emptyPcb, indexPcbNets, pcbLayer, PCB_LIMITS, type PcbPoint, type PcbDocument } from "../core/pcb.ts";
import type {
  Importer
}
from "./types.ts";
type Pt = PcbPoint;
type Attr = Record<string,string>;
interface XmlNode {
  tag: string;
  a: Attr;
  children: XmlNode[];
  text?: string
}
interface Edge {
  a: Pt;
  b: Pt;
  c?: Pt;
  r?: number;
  sweep?: number;
  side?: string;
  width?: number;
  net?: string;
  layer?: string
}
interface RawPad {
  ref: string;
  num: string;
  at: Pt;
  w: number;
  h: number;
  rot: number;
  shape: string;
  side: string;
  drill: number;
  radius: number;
  octagon: boolean
}
interface RawPart {
  ref: string;
  value: string;
  package: string;
  at: Pt;
  w: number;
  h: number;
  rot: number;
  side: string
}
interface Raw {
  tracks: Edge[];
  vias: number[][];
  pads: RawPad[];
  parts: RawPart[];
  edges: Edge[];
  silk: Edge[];
  holes: number[][];
  omitted: string[]
}
const rad = Math.PI / 180;
const point = (x: string | number, y: string | number): Pt => [Number(x),Number(y)];
const dist = (a: Pt,b: Pt) => Math.hypot(a[0]-b[0],a[1]-b[1]);
const rotate = (p: Pt,angle: number): Pt => [p[0]*Math.cos(angle*rad)-p[1]*Math.sin(angle*rad),p[0]*Math.sin(angle*rad)+p[1]*Math.cos(angle*rad)];
const decode = (s: string) => s.replace(/&(?:quot|apos|lt|gt|amp|#\d+|#x[\da-f]+);/gi,entity=>{
  if(entity.startsWith("&#")){
    const code=parseInt(entity.slice(entity[2]==="x"?3:2,-1),entity[2]==="x"?16:10);
    return code>0&&code<=0x10ffff?String.fromCodePoint(code):"?";
  }
  return ({
    '&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&amp;':'&'
  }
  [entity]!);
});// Eagle's XML contains no mixed-content geometry. Ignore the DTD and never resolve entities.
export function xml(text: string): XmlNode {
  checkPcbText(text);
  let count = 0;
  const root: XmlNode = {
    tag: '', a: {}, children: []
  }, stack = [root];
  let end = 0;
  for (const m of text.matchAll(/<([^>]+)>/g)) {
    if(m.index > end) stack.at(-1)!.text = (stack.at(-1)!.text ?? "") + decode(text.slice(end,m.index));
    end = m.index + m[0].length;
    const t = m[1];
    if (/^[!?]/.test(t)) continue;
    if (++count > PCB_LIMITS.primitives * 4 || stack.length > PCB_LIMITS.depth) throw Error('PCB XML count limit exceeded');
    if (t[0] === '/') {
      if(stack.length < 2 || stack.at(-1)!.tag !== t.slice(1).trim()) throw Error('Malformed Eagle XML');
      stack.pop();
      continue;
    }
    const tag = t.match(/^\S+/)![0], a: Attr = {};
    for (const p of t.matchAll(/([\w:-]+)=(?:"([^"]*)"|'([^']*)')/g)) a[p[1]] = decode(p[2] ?? p[3]);
    const n: XmlNode = {
      tag, a, children: []
    };
    stack.at(-1)!.children.push(n);
    if (!t.endsWith('/')) stack.push(n);
  }
  if(stack.length !== 1) throw Error('Malformed Eagle XML');
  return root;
}
const kids = (n: XmlNode | undefined, tag: string): XmlNode[] => n?.children.filter(c => c.tag === tag) ?? [];
const child = (n: XmlNode | undefined, tag: string) => kids(n, tag)[0];
const descendants = (n: XmlNode, tag: string): XmlNode[] => [...kids(n, tag), ...n.children.flatMap(c => descendants(c, tag))];
function curved(a: Pt, b: Pt, degrees: number): Edge {
  if (!degrees) return {
    a, b
  };
  const theta = degrees * rad, dx = b[0] - a[0], dy = b[1] - a[1];
  const c: Pt = [(a[0] + b[0]) / 2 - dy / (2 * Math.tan(theta / 2)), (a[1] + b[1]) / 2 + dx / (2 * Math.tan(theta / 2))];
  return {
    a, b, c, sweep: degrees, r: dist(a, c)
  };
}
function sample(e: Edge): Pt[] {
  if (!e.c || !e.r || !e.sweep) return [e.a, e.b];
  const n = Math.ceil(Math.abs(e.sweep) / 2), a = Math.atan2(e.a[1] - e.c![1], e.a[0] - e.c![0]);
  return Array.from({
    length: n + 1
  }, (_, i) => [e.c![0] + e.r! * Math.cos(a + e.sweep! * rad * i / n), e.c![1] + e.r! * Math.sin(a + e.sweep! * rad * i / n)]);
}
const eagleWire = (a: Attr) => curved(point(a.x1, a.y1), point(a.x2, a.y2), Number(a.curve ?? 0));
export function parseEagle(text: string): Raw {
  const doc = xml(text), board = descendants(doc, 'board')[0], plain = child(board, 'plain');
  if(!board) throw Error('Not an Eagle XML board');
  const out: Raw = {
    tracks: [], vias: [], pads: [], parts: [], edges: [], silk: [], holes: [], omitted: []
  };
  const params = Object.fromEntries(descendants(board, 'param').map(n => [n.a.name, n.a.value]));
  const length = (key: string, fallback: number) => params[key] ? parseFloat(params[key]) * (params[key].endsWith('mil') ? 0.0254 : 1) : fallback;
  const diameter = (a: Attr, via = false) => Number(a.diameter) || Number(a.drill) + 2 * Math.max(length(via ? 'rlMinViaOuter' : 'rlMinPadTop', 0.254), Math.min(length(via ? 'rlMaxViaOuter' : 'rlMaxPadTop', 0.508), Number(a.drill) * Number(params[via ? 'rvViaOuter' : 'rvPadTop'] ?? 0.25)));
  for (const n of kids(plain, 'wire')) if (n.a.layer === '20') out.edges.push(eagleWire(n.a));
  for (const n of kids(plain, 'hole')) out.holes.push([+n.a.x, +n.a.y, +n.a.drill / 2]);
  const packages = new Map<string,XmlNode>();
  for (const lib of kids(child(board, 'libraries'), 'library')) for (const pkg of kids(child(lib, 'packages'), 'package')) packages.set(`${lib.a.name}:${pkg.a.name}`, pkg);
  for (const el of kids(child(board, 'elements'), 'element')) {
    const a = el.a, pkg = packages.get(`${a.library}:${a.package}`);
    if (!pkg) throw Error(`Missing package ${a.package}`);
    const mirror = (a.rot ?? '').includes('M'), rot = Number((a.rot ?? '').match(/R([\d.-]+)/)?.[1] ?? 0), side = mirror ? 'bottom' : 'top';
    const local = (p: Pt): Pt => {
      const q = rotate([p[0] * (mirror ? -1 : 1), p[1]], rot);
      return [q[0] + +a.x, q[1] + +a.y];
    };
    const lines = kids(pkg, 'wire').filter(n => n.a.layer === '21' || n.a.layer === '22').map(n => eagleWire(n.a));// tDocu supplies complete body outlines when tPlace only has pad-clearance fragments.
    const geometry = (layer: string): Pt[] => {
      const points = kids(pkg, 'wire').filter(n => n.a.layer === layer).flatMap(n => sample(eagleWire(n.a)));
      for (const n of kids(pkg, 'rectangle').filter(n => n.a.layer === layer)) points.push(point(n.a.x1, n.a.y1), point(n.a.x2, n.a.y2));
      for (const n of kids(pkg, 'circle').filter(n => n.a.layer === layer)) {
        const {
          x, y, radius
        }
        = n.a;
        points.push([+x - +radius, +y - +radius], [+x + +radius, +y + +radius]);
      }
      return points;
    };
    const extent = (pts: Pt[]) => pts.length ? [Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1]))] : [0, 0];
    const placeBody = geometry('21'), docBody = geometry('51'), placeSize = extent(placeBody), docSize = extent(docBody);
    const useDoc = docBody.length && (Math.min(...placeSize) < 0.4 || docSize[0] * docSize[1] < placeSize[0] * placeSize[1]);
    const body = useDoc ? docBody : placeBody;
    const padBounds: Pt[] = [];
    for (const n of pkg.children.filter(n => n.tag === 'pad' || n.tag === 'smd')) {
      const p = n.a, through = n.tag === 'pad', size = diameter(p), elongation = Number(params[p.shape === 'offset' ? 'psElongationOffset' : 'psElongationLong'] ?? 100) / 100;
      const w = through ? size * (p.shape === 'long' || p.shape === 'offset' ? 1 + elongation : 1) : +p.dx, h = through ? size : +p.dy;
      const pp = point(p.x, p.y), pr = Number((p.rot ?? '').match(/R([\d.-]+)/)?.[1] ?? 0);
      for (const dx of [-w / 2, w / 2]) for (const dy of [-h / 2, h / 2]) {
        const q = rotate([dx, dy], pr);
        padBounds.push([pp[0] + q[0], pp[1] + q[1]]);
      }
      out.pads.push({
        ref: a.name, num: p.name, at: local(pp), w, h, rot: rot + (mirror ? -pr : pr), shape: through ? p.shape === 'square' ? 'rect' : p.shape === 'long' || p.shape === 'offset' ? 'oblong' : 'circle' : +p.roundness === 100 ? 'oblong' : 'rect', side: through ? 'both' : (+p.layer === 1) !== mirror ? 'top' : 'bottom', drill: through ? +p.drill : 0, radius: through ? 0 : Math.min(w, h) * Number(p.roundness ?? 0) / 200, octagon: p.shape === 'octagon'
      });
    }
    if (!body.length && !padBounds.length) {
      out.omitted.push(`${a.name} (${a.package}: documentation only)`);
      continue;
    }
    const bounds = body.length ? body : padBounds;
    const xs = bounds.map(p => p[0]), ys = bounds.map(p => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    out.parts.push({
      ref: a.name, value: a.value, package: a.package, at: local([(minX + maxX) / 2, (minY + maxY) / 2]), w: maxX - minX, h: maxY - minY, rot, side
    });
    for (const line of lines) out.silk.push({
      ...line, a: local(line.a), b: local(line.b), c: line.c && local(line.c), sweep: (line.sweep ?? 0) * (mirror ? -1 : 1), side
    });
    for (const n of kids(pkg, 'rectangle').filter(n => n.a.layer === '21')) {
      const a = n.a, pts = [point(a.x1, a.y1), point(a.x2, a.y1), point(a.x2, a.y2), point(a.x1, a.y2)];
      pts.forEach((p, i) => out.silk.push({
        a: local(p), b: local(pts[(i + 1) % 4]), side
      }));
    }
    for (const n of kids(pkg, 'circle').filter(n => n.a.layer === '21')) {
      const a = n.a, c = point(a.x, a.y), r = +a.radius, p: Pt = [+a.x - r, +a.y], q: Pt = [+a.x + r, +a.y];
      for (const [start, end] of [[p, q], [q, p]]) out.silk.push({
        a: local(start), b: local(end), c: local(c), r, sweep: mirror ? -180 : 180, side
      });
    }
    for (const n of kids(pkg, 'hole')) out.holes.push([...local(point(n.a.x, n.a.y)), +n.a.drill / 2]);
  }
  for (const sig of kids(child(board, 'signals'), 'signal')) {
    for (const n of kids(sig, 'wire')) if (+n.a.layer >= 1 && +n.a.layer <= 16) out.tracks.push({
      ...eagleWire(n.a), width: +n.a.width, net: sig.a.name, layer: n.a.layer, side: n.a.layer === '1' ? 'top' : n.a.layer === '16' ? 'bottom' : `In${+n.a.layer - 1}.Cu`
    });
    for (const n of kids(sig, 'via')) out.vias.push([+n.a.x, +n.a.y, diameter(n.a, true) / 2, +n.a.drill / 2]);
  }
  return out;
}
export function parseEagleDocument(text: string, name = "PCB"): PcbDocument {
  const raw = parseEagle(text), tree = xml(text), board = descendants(tree,"board")[0], d=emptyPcb(name);
  d.yAxis="up";
  let seq=0;
  const id=()=>`e${seq++}`;
  const layerName=(n:string)=> n==="1"?"F.Cu":n==="16"?"B.Cu":+n>1&&+n<16?`In${+n-1}.Cu`:({
    "20":"Edge.Cuts","21":"F.SilkS","22":"B.SilkS","29":"F.Mask","30":"B.Mask","31":"F.Paste","32":"B.Paste"
  }
  [n] ?? `Eagle.${n}`);
  const layerSetup=descendants(board,"param").find(n=>n.a.name==="layerSetup")?.a.value;
  const copperStack=layerSetup ? new Set((layerSetup.match(/\d+/g)??[]).map(Number)) : undefined;
  for(const n of descendants(tree,"layer")) {
    const number=+n.a.number;
    // The layer table includes unused routing layers; only the design-rule stack is physical copper.
    if(number>=1&&number<=16&&(copperStack ? !copperStack.has(number) : n.a.active==="no"))continue;
    const l=pcbLayer(d,layerName(n.a.number));
    l.name=n.a.name || l.id;
    l.order=+n.a.number;
  }
  pcbLayer(d,"F.Cu").order=1;
  pcbLayer(d,"B.Cu").order=16;
  const addEdge=(e:Edge,layer:string)=>pcbLayer(d,layer).paths.push({
    id:id(),points:sample(e),width:e.width ?? 0.15,net:e.net
  });
  raw.tracks.forEach(e=>addEdge(e,layerName(e.layer!)));
  raw.edges.forEach(e=>{
    addEdge(e,"Edge.Cuts");
    d.outline.push(sample(e));
  });
  const signals=kids(child(board,"signals"),"signal"), padNet=new Map<string,string>();
  for(const sig of signals) for(const c of kids(sig,"contactref")) padNet.set(`${c.a.element}.${c.a.pad}`,sig.a.name);
  const pins = new Map<string,string[]>();
  raw.pads.forEach(p=>{
    const pid=id(),ls=p.side==="both"?d.layers.filter(l=>l.kind==="copper").map(l=>l.id):[p.side==="bottom"?"B.Cu":"F.Cu"];
    d.pads.push({
      id:pid,number:p.num,part:p.ref,at:p.at,size:[p.w,p.h],rotation:p.rot,shape:p.shape,layers:ls,net:padNet.get(`${p.ref}.${p.num}`)
    });
    const ps=pins.get(p.ref) ?? [];
    ps.push(pid);
    pins.set(p.ref,ps);
    if(p.drill)d.drills.push({
      id:id(),at:p.at,diameter:p.drill,plated:true
    });
  });
  const packages = new Map<string,XmlNode>();
  for(const lib of kids(child(board,"libraries"),"library"))for(const pkg of kids(child(lib,"packages"),"package"))packages.set(`${lib.a.name}:${pkg.a.name}`,pkg);
  for(const element of kids(child(board,"elements"),"element")){
    const a=element.a,mirror=(a.rot??"").includes("M"),rotation=Number((a.rot??"").match(/R([\d.-]+)/)?.[1]??0),pkg=packages.get(`${a.library}:${a.package}`);
    const local=(p:Pt):Pt=>{
      const q=rotate([mirror?-p[0]:p[0],p[1]],rotation);
      return [q[0]+ +a.x,q[1]+ +a.y];
    };
    const layer=(n:string)=>layerName(mirror?({
      "1":"16","16":"1","21":"22","22":"21","29":"30","30":"29","31":"32","32":"31"
    }
    [n]??n):n);
    d.parts.push({
      ref:a.name,value:a.value??"",footprint:`${a.library}:${a.package}`,side:mirror?"bottom":"top",position:[+a.x,+a.y],rotation,pins:pins.get(a.name)??[]
    });
    for(const n of pkg?.children??[]){
      const a=n.a,l=layer(a.layer);
      if(n.tag==="wire"){
        const e=eagleWire(a),pts=sample(e).map(local);
        pcbLayer(d,l).paths.push({
          id:id(),points:pts,width:+a.width||0.1
        });
        if(l==="Edge.Cuts")d.outline.push(pts);
      }
      if(n.tag==="text")pcbLayer(d,l).texts.push({
        at:local(point(a.x,a.y)),text:(n.text??"").replace(">NAME",element.a.name).replace(">VALUE",element.a.value??""),size:+a.size||1,rotation:rotation+Number((a.rot??"").match(/R([\d.-]+)/)?.[1]??0)
      });
      if(n.tag==="rectangle"){
        const pts:Pt[]=[point(a.x1,a.y1),point(a.x2,a.y1),point(a.x2,a.y2),point(a.x1,a.y2),point(a.x1,a.y1)];
        pcbLayer(d,l).paths.push({
          id:id(),points:pts.map(local),width:0,filled:true
        });
      }
      if(n.tag==="circle"){
        const c=point(a.x,a.y),r=+a.radius,pts=Array.from({
          length:65
        },(_,i):Pt=>[c[0]+r*Math.cos(i*Math.PI/32),c[1]+r*Math.sin(i*Math.PI/32)]);
        pcbLayer(d,l).paths.push({
          id:id(),points:pts.map(local),width:+a.width||0.1
        });
      }
    }
  }
  raw.holes.forEach(h=>d.drills.push({
    id:id(),at:[h[0],h[1]],diameter:h[2]*2,plated:false
  }));
  for(const sig of signals) {
    for(const v of kids(sig,"via")){
      const a=v.a,at:Pt=[+a.x,+a.y],extent=(a.extent??"1-16").split("-").map(Number),ls=d.layers.filter(l=>l.kind==="copper" && l.order>=extent[0] && l.order<=extent[1]).map(l=>l.id);
      d.vias.push({
        id:id(),at,diameter:+a.diameter||+a.drill+0.5,drill:+a.drill,layers:ls,net:sig.a.name
      });
      d.drills.push({
        id:id(),at,diameter:+a.drill,plated:true
      });
    }
    for(const poly of kids(sig,"polygon")){
      const vertices=kids(poly,"vertex"),pts:Pt[]=[];
      vertices.forEach((v,i)=>{
        const next=vertices[(i+1)%vertices.length];
        pts.push(...sample(curved(point(v.a.x,v.a.y),point(next.a.x,next.a.y),+(v.a.curve??0))).slice(0,-1));
      });
      if(pts.length)pcbLayer(d,layerName(poly.a.layer)).paths.push({
        id:id(),points:[...pts,pts[0]],width:+poly.a.width||0.1,closed:true,filled:false,net:sig.a.name
      });
    }
  }
  const plain=child(board,"plain");
  for(const n of kids(plain,"wire")) if(n.a.layer!=="20")addEdge({
    ...eagleWire(n.a),width:+n.a.width
  },layerName(n.a.layer));
  for(const n of kids(plain,"text"))pcbLayer(d,layerName(n.a.layer)).texts.push({
    at:point(n.a.x,n.a.y),text:n.text??"",size:+n.a.size||1,rotation:Number((n.a.rot??"").match(/R([\d.-]+)/)?.[1]??0)
  });
  if(d.drills.length)pcbLayer(d,"Drill","drill");
  d.outline=stitchPcbOutline(d.outline);
  // Keep physical copper even without tracks: pads and vias still reference these layers.
  d.layers=d.layers.filter(l=>l.kind==="copper"||l.kind==="drill"||l.paths.length>0||l.texts.length>0);
  indexPcbNets(d);
  return assertPcb(d);
}
export const eagleBrdImporter: Importer={
  id:"eagle-brd",label:"Eagle / Fusion PCB",extensions:[".brd"],status:"ready",notes:"XML board layout with copper, components, nets and drills.",async import(file){
    return {
      kind:"pcb-document",document:parseEagleDocument(new TextDecoder().decode(file.data),file.name)
    };
  }
};
