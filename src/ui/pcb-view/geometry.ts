import { type PcbDocument, type PcbPoint, type PcbPath } from "../../core/pcb.ts";
export interface Primitive {
  id:string;
  layer:string;
  points:PcbPoint[];
  holes?:PcbPoint[][];
  width:number;
  filled:boolean;
  net?:string;
  clear?:boolean;
  kind:"path"|"pad"|"via"|"drill";
  bounds:Bounds
}
export type Bounds=[number,number,number,number];
export const intersects=(a:Bounds,b:Bounds)=>a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];
export function primitive(id:string,layer:string,points:PcbPoint[],width:number,filled:boolean,kind:Primitive["kind"],net?:string,clear=false):Primitive {
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const [x,y] of points){
    x0=Math.min(x0,x);
    y0=Math.min(y0,y);
    x1=Math.max(x1,x);
    y1=Math.max(y1,y);
  }
  return {
    id,layer,points,width,filled,kind,net,clear,bounds:[x0-width/2,y0-width/2,x1+width/2,y1+width/2]
  };
}
const circle=(at:PcbPoint,r:number):PcbPoint[]=>Array.from({
  length:33
},(_,i)=>[at[0]+r*Math.cos(i*Math.PI/16),at[1]+r*Math.sin(i*Math.PI/16)]);
export function pcbPrimitives(doc:PcbDocument):Primitive[]{
  const out:Primitive[]=[];
  for(const l of doc.layers)for(const p of l.paths)if(p.points.length){
    const item=primitive(p.id,l.id,[...p.points,...(p.holes?.flat()??[])],p.width,!!p.filled,"path",p.net,p.polarity==="clear");
    item.points=p.points;
    item.holes=p.holes;
    out.push(item);
  }
  for(const p of doc.pads){
    if(p.sourcePath)continue;
    const [w,h]=p.size,a=p.rotation*Math.PI/180;
    let pts:PcbPoint[];
    if(p.shape==="circle")pts=circle([0,0],w/2);
    else if(p.shape==="oval"||p.shape==="oblong"||p.shape==="roundrect"){
      const r=Math.min(w,h)/2;
      pts=Array.from({
        length:33
      },(_,i):PcbPoint=>{
        const t=i*Math.PI/16;
        return [r*Math.cos(t)+Math.sign(Math.cos(t))*(w/2-r),r*Math.sin(t)+Math.sign(Math.sin(t))*(h/2-r)];
      });
    }else pts=[[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2],[-w/2,-h/2]];
    pts=pts.map(([x,y])=>[p.at[0]+x*Math.cos(a)-y*Math.sin(a),p.at[1]+x*Math.sin(a)+y*Math.cos(a)]);
    for(const l of p.layers)out.push(primitive(p.id,l,pts,0,true,"pad",p.net));
  }
  for(const v of doc.vias)for(const l of v.layers)out.push(primitive(v.id,l,circle(v.at,v.diameter/2),0,true,"via",v.net));
  for(const h of doc.drills)out.push(primitive(h.id,"Drill",h.end?[h.at,h.end]:[h.at],h.diameter,false,"drill"));
  return out;
}
interface Node {
  bounds:Bounds;
  items?:Primitive[];
  left?:Node;
  right?:Node
}
export class SpatialIndex {
  private root:Node;
  constructor(items:Primitive[]){
    const build=(items:Primitive[],depth:number):Node=>{
      const bounds:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
      for(const p of items){
        bounds[0]=Math.min(bounds[0],p.bounds[0]);
        bounds[1]=Math.min(bounds[1],p.bounds[1]);
        bounds[2]=Math.max(bounds[2],p.bounds[2]);
        bounds[3]=Math.max(bounds[3],p.bounds[3]);
      }
      if(items.length<=16)return {
        bounds,items
      };
      const axis=depth%2;
      items.sort((a,b)=>(a.bounds[axis]+a.bounds[axis+2])-(b.bounds[axis]+b.bounds[axis+2]));
      const m=items.length>>1;
      return {
        bounds,left:build(items.slice(0,m),depth+1),right:build(items.slice(m),depth+1)
      };
    };
    this.root=build([...items],0);
  }
  query(bounds:Bounds):Primitive[]{
    const out:Primitive[]=[];
    const visit=(n:Node)=>{
      if(!intersects(n.bounds,bounds))return;
      if(n.items){
        for(const p of n.items)if(intersects(p.bounds,bounds))out.push(p);
      }else{
        visit(n.left!);
        visit(n.right!);
      }
    };
    visit(this.root);
    return out;
  }
}
export function segmentDistance(p:PcbPoint,a:PcbPoint,b:PcbPoint){
  const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
}
export function inside(point:PcbPoint,points:PcbPoint[]){
  let result=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if((a[1]>point[1])!==(b[1]>point[1])&&point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
  }
  return result;
}
export function hitPrimitive(p:Primitive,point:PcbPoint,tolerance=0){
  if(p.filled&&[p.points,...p.holes??[]].reduce((parity,ring)=>parity!==inside(point,ring),false))return true;
  if(p.points.length===1)return Math.hypot(point[0]-p.points[0][0],point[1]-p.points[0][1])<=p.width/2+tolerance;
  for(let i=1;i<p.points.length;i++)if(segmentDistance(point,p.points[i-1],p.points[i])<=p.width/2+tolerance)return true;
  return false;
}
function crossing(a:PcbPoint,b:PcbPoint,c:PcbPoint,d:PcbPoint):PcbPoint|undefined{
  const ux=b[0]-a[0],uy=b[1]-a[1],vx=d[0]-c[0],vy=d[1]-c[1],den=ux*vy-uy*vx;
  if(Math.abs(den)<1e-12)return;
  const t=((c[0]-a[0])*vy-(c[1]-a[1])*vx)/den,u=((c[0]-a[0])*uy-(c[1]-a[1])*ux)/den;
  if(t>=0&&t<=1&&u>=0&&u<=1)return [a[0]+t*ux,a[1]+t*uy];
}
export function inferCopperConnectivity(doc:PcbDocument):Record<string,string>{
  const copper=new Set(doc.layers.filter(l=>l.kind==="copper").map(l=>l.id)),all=pcbPrimitives(doc).filter(p=>copper.has(p.layer)),items=all.filter(p=>!p.clear),index=new SpatialIndex(all),parent=new Map(items.map(p=>[p.id,p.id]));
  let comparisons=0;
  const find=(id:string):string=>{
    let root=id;
    while(parent.get(root)!==root)root=parent.get(root)!;
    while(id!==root){
      const next=parent.get(id)!;
      parent.set(id,root);
      id=next;
    }
    return root;
  };
  const join=(a:string,b:string)=>{
    const x=find(a),y=find(b);
    if(x!==y)parent.set(y,x);
  };
  const paintOrder=new WeakMap(all.map((p,i)=>[p,i] as const));
  const conductive=(p:PcbPoint,layer:string)=>{
    let top:Primitive|undefined;
    for(const candidate of index.query([p[0],p[1],p[0],p[1]]))if(candidate.layer===layer&&hitPrimitive(candidate,p)&&(!top||paintOrder.get(candidate)!>paintOrder.get(top)!))top=candidate;
    return !!top&&!top.clear;
  };
  for(const a of items)for(const b of index.query(a.bounds)){
    if(b.clear||a.id>=b.id||a.layer!==b.layer||find(a.id)===find(b.id))continue;
    if(++comparisons>5_000_000)throw Error("PCB connectivity complexity limit exceeded");
    if(a.net&&b.net&&a.net!==b.net)continue;
    let touching=false;
    for(const p of a.points)if(hitPrimitive(b,p,a.width/2+0.0001)&&conductive(p,a.layer)){
      touching=true;
      break;
    }
    if(!touching)for(const p of b.points)if(hitPrimitive(a,p,b.width/2+0.0001)&&conductive(p,a.layer)){
      touching=true;
      break;
    }
    if(!touching)outer:for(let i=1;i<a.points.length;i++)for(let j=1;j<b.points.length;j++){
      if(++comparisons>5_000_000)throw Error("PCB connectivity complexity limit exceeded");
      const p=crossing(a.points[i-1],a.points[i],b.points[j-1],b.points[j]);
      if(p&&conductive(p,a.layer)){
        touching=true;
        break outer;
      }
    }
    if(touching)join(a.id,b.id);
  }
  for(const drill of doc.drills.filter(d=>d.plated)){
    const radius=drill.diameter/2,center=drill.at;
    const contacts=index.query([center[0]-radius,center[1]-radius,center[0]+radius,center[1]+radius]).filter(p=>!p.clear&&Array.from({
      length:16
    },(_,i):PcbPoint=>[center[0]+radius*1.001*Math.cos(i*Math.PI/8),center[1]+radius*1.001*Math.sin(i*Math.PI/8)]).some(q=>hitPrimitive(p,q)&&conductive(q,p.layer)));
    for(let i=1;i<contacts.length;i++)join(contacts[0].id,contacts[i].id);
  }
  const result=Object.fromEntries([...parent.keys()].map(id=>[id,find(id)]));
  for(const pad of doc.pads)if(pad.sourcePath&&result[pad.sourcePath])result[pad.id]=result[pad.sourcePath];
  return result;
}
export function highlightedNet(doc:PcbDocument,id:string,groups:Record<string,string>={}):Set<string>{
  const all=[...doc.pads,...doc.vias,...doc.layers.flatMap(l=>l.paths)],p=all.find(p=>p.id===id);
  if(p?.net)return new Set(doc.nets[p.net]??all.filter(q=>q.net===p.net).map(q=>q.id));
  const group=groups[id];
  return new Set(group?Object.keys(groups).filter(k=>groups[k]===group):[id]);
}
export function pathFromPrimitive(p:Primitive):PcbPath{
  return {
    id:p.id,points:p.points,width:p.width,filled:p.filled
  };
}
