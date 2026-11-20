import type { PcbPoint } from "./pcb.ts";

export interface PolygonPaint { rings:PcbPoint[][]; clear?:boolean }
export interface PolygonCell { points:PcbPoint[]; group:number }
export const POLYGON_LIMIT="Model limit: PCB polygon complexity limit exceeded";
export function strokePolygons(points:PcbPoint[],width:number):PcbPoint[][]{
  if(width<=0)return [];
  const r=width/2,out:PcbPoint[][]=[];
  for(let i=0;i<points.length;i++){
    const a=points[i];
    out.push(Array.from({length:33},(_,j):PcbPoint=>[a[0]+r*Math.cos(j*Math.PI/16),a[1]+r*Math.sin(j*Math.PI/16)]));
    if(i){const b=points[i-1],d=Math.hypot(a[0]-b[0],a[1]-b[1]);if(d){const x=(a[1]-b[1])*r/d,y=(b[0]-a[0])*r/d;out.push([[a[0]+x,a[1]+y],[b[0]+x,b[1]+y],[b[0]-x,b[1]-y],[a[0]-x,a[1]-y],[a[0]+x,a[1]+y]]);}}
  }
  return out;
}
/** Vertical decomposition of ordered, even-odd polygon paints. Intersections split
 * slabs before classification, so clears may disconnect an individual source. */
export function paintPolygons(shapes:PolygonPaint[],spend:(n?:number)=>void=(()=>{let work=0;return (n=1)=>{if((work+=n)>2_000_000)throw Error(POLYGON_LIMIT);};})()):PolygonCell[]{
  const edges:{a:PcbPoint;b:PcbPoint;shape:number}[]=[],xs:number[]=[];
  shapes.forEach((shape,index)=>shape.rings.forEach(ring=>{
    spend(ring.length);
    for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      xs.push(a[0]);
      if(a[0]!==b[0])edges.push({a,b,shape:index});
    }
  }));
  // Bound before the pair scan, including pairs which do not intersect.
  spend(edges.length*(edges.length-1)/2);
  for(let i=0;i<edges.length;i++)for(let j=i+1;j<edges.length;j++){
    const {a,b}=edges[i],{a:c,b:d}=edges[j],ux=b[0]-a[0],uy=b[1]-a[1],vx=d[0]-c[0],vy=d[1]-c[1],den=ux*vy-uy*vx;
    if(Math.abs(den)<1e-14)continue;
    const t=((c[0]-a[0])*vy-(c[1]-a[1])*vx)/den,u=((c[0]-a[0])*uy-(c[1]-a[1])*ux)/den;
    if(t>0&&t<1&&u>0&&u<1)xs.push(a[0]+t*ux);
  }
  const cuts:number[]=[],cells:PolygonCell[]=[],parent:number[]=[];
  for(const x of [...new Set(xs)].sort((a,b)=>a-b))if(!cuts.length||x-cuts.at(-1)!>1e-10)cuts.push(x);
  const root=(i:number):number=>{let r=i;while(parent[r]!==r)r=parent[r];while(i!==r){const j=parent[i];parent[i]=r;i=j;}return r;};
  let previous:{low:number;high:number;leftHigh:number;id:number}[]=[];
  const y=(e:typeof edges[number],x:number)=>e.a[1]+(x-e.a[0])*(e.b[1]-e.a[1])/(e.b[0]-e.a[0]);
  for(let k=1;k<cuts.length;k++){
    const left=cuts[k-1],right=cuts[k],mid=(left+right)/2,current:{low:number;high:number;leftHigh:number;id:number}[]=[];
    if(right-left<1e-10)continue;
    spend(edges.length);
    const crossing=edges.filter(e=>mid>Math.min(e.a[0],e.b[0])&&mid<Math.max(e.a[0],e.b[0])).sort((a,b)=>y(a,mid)-y(b,mid)),active=new Set<number>();
    for(let i=0;i<crossing.length-1;i++){
      const a=crossing[i],b=crossing[i+1];
      if(active.has(a.shape))active.delete(a.shape);else active.add(a.shape);
      spend(active.size+1);
      let top=-1;for(const index of active)top=Math.max(top,index);
      if(top<0||shapes[top].clear||y(b,mid)-y(a,mid)<1e-10)continue;
      const id=cells.length,lo=y(a,left),hi=y(b,left),rlo=y(a,right),rhi=y(b,right);
      parent.push(id);cells.push({points:[[left,lo],[right,rlo],[right,rhi],[left,hi],[left,lo]],group:id});
      // Consecutive cells within a slab share an edge, including an internal paint boundary.
      const last=current.at(-1);
      if(last&&Math.abs(last.high-rlo)<1e-9&&Math.abs(last.leftHigh-lo)<1e-9)parent[root(id)]=root(last.id);
      spend(previous.length);
      for(const p of previous)if(Math.min(hi,p.high)-Math.max(lo,p.low)>1e-9)parent[root(id)]=root(p.id);
      current.push({low:rlo,high:rhi,leftHigh:hi,id});
    }
    previous=current;
  }
  const groups=new Map<number,number>();
  for(const cell of cells){const r=root(cell.group);if(!groups.has(r))groups.set(r,groups.size);cell.group=groups.get(r)!;}
  return cells;
}
