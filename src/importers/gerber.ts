import { compressionFeature } from "../core/budgets.ts";
import { paintPolygons } from "../core/pcb-polygons.ts";
import { expandMacro, convexHull } from "./gerber-macro.ts";
import { stitchPcbOutline, assertPcb, checkPcbText, emptyPcb, indexPcbNets, pcbLayer, PCB_LIMITS, type PcbDocument, type PcbPoint, type PcbPath } from "../core/pcb.ts";
import type {
  Importer, SourceFile
}
from "./types.ts";
export const FAB_EXTENSIONS = [".gbr", ".ger", ".gerber", ".gtl", ".gbl", ".gto", ".gbo", ".gts", ".gbs", ".gtp", ".gbp", ".gko", ".gm1", ".g1", ".g2", ".g3", ".g4", ".g5", ".g6", ".g7", ".g8", ".g9", ".txt", ".drl", ".xln", ".exc", ".zip"];
export function detectPcbLayer(name: string, fileFunction = "") {
  const f=fileFunction.toLowerCase(),n=name.toLowerCase();
  if(f.includes("copper")){
    const order=Number(f.match(/l(\d+)/)?.[1]??1);
    return f.includes("bot")?"B.Cu":f.includes("top")?"F.Cu":`In${order-1}.Cu`;
  }
  if(/profile|outline/.test(f))return "Edge.Cuts";
  if(/drill|^(?:non)?plated,/.test(f))return "Drill";
  if(/soldermask|legend|paste/.test(f))return `${f.includes("bot")?"B":"F"}.${f.includes("legend")?"SilkS":f.includes("paste")?"Paste":"Mask"}`;
  const ext=n.split(".").at(-1)!,map:Record<string,string>={
    gtl:"F.Cu",gbl:"B.Cu",gto:"F.SilkS",gbo:"B.SilkS",gts:"F.Mask",gbs:"B.Mask",gtp:"F.Paste",gbp:"B.Paste",gko:"Edge.Cuts",gm1:"Edge.Cuts",drl:"Drill",xln:"Drill",exc:"Drill",txt:"Drill"
  };
  if(map[ext])return map[ext];
  if(/^g\d+$/.test(ext))return `In${Number(ext.slice(1))}.Cu`;
  if(/edge[._-]?cuts|outline|profile|dimension/.test(n))return "Edge.Cuts";
  if(/drill|pth|npth/.test(n))return "Drill";
  const ki=n.match(/(?:^|[-_.])(f|b|in\d+)[-_.](cu|silks|mask|paste)/);
  if(ki)return `${ki[1]==="f"?"F":ki[1]==="b"?"B":`In${ki[1].slice(2)}`}.${{
    cu:"Cu",silks:"SilkS",mask:"Mask",paste:"Paste"
  }
  [ki[2]]}`;
  const side=/bottom|back|bplace|bcream|bstop/.test(n)?"B":"F";
  if(/silk|legend|[tb]place/.test(n))return `${side}.SilkS`;
  if(/mask|[tb]stop/.test(n))return `${side}.Mask`;
  if(/paste|[tb]cream/.test(n))return `${side}.Paste`;
  if(/copper|top|bottom/.test(n))return `${side}.Cu`;
  return name;
}
interface Aperture {
  attributes?:Record<string,string>;
  macro?:string[];
  shape: string;
  values: number[];
  function?: string
}
const numberField=(s:string|undefined,integer:number,decimal:number,zero:string,unit:number)=>{
  if(s===undefined)return undefined;
  const sign=s.startsWith("-")?-1:1,t=s.replace(/^[+-]/,"");
  return (t.includes(".")?Number(s):sign*Number(zero==="T"?t.padEnd(integer+decimal,"0"):t)/10**decimal)*unit;
};
function arcPoints(a:PcbPoint,b:PcbPoint,c:PcbPoint,cw:boolean):PcbPoint[]{
  const r=Math.hypot(a[0]-c[0],a[1]-c[1]);
  let sweep=Math.atan2(b[1]-c[1],b[0]-c[0])-Math.atan2(a[1]-c[1],a[0]-c[0]);
  if(cw){
    while(sweep>=-1e-10)sweep-=2*Math.PI;
  }else{
    while(sweep<=1e-10)sweep+=2*Math.PI;
  }
  const start=Math.atan2(a[1]-c[1],a[0]-c[0]),steps=Math.max(2,Math.min(1024,Math.ceil(Math.abs(sweep)*Math.sqrt(Math.max(r,0.1)/0.01))));
  return Array.from({
    length:steps+1
  },(_,i):PcbPoint=>i===steps?b:[c[0]+r*Math.cos(start+sweep*i/steps),c[1]+r*Math.sin(start+sweep*i/steps)]);
}
export function parseGerber(text:string,name="board.gbr",doc=emptyPcb(name)):PcbDocument {
  checkPcbText(text);
  doc.yAxis="up";
  const functionAttr=text.match(/%TF\.FileFunction,([^*]*)\*%/)?.[1]??"",layerId=detectPcbLayer(name,functionAttr),l=pcbLayer(doc,layerId,layerId==="Drill"?"drill":undefined);
  const drillFunction=functionAttr.match(/^(NonPlated|Plated),(\d+),(\d+),/i),drillSpan=drillFunction?[+drillFunction[2],+drillFunction[3]] as [number,number]:undefined;
  l.attributes={
    FileFunction:functionAttr
  };
  if(l.kind==="copper")l.order=Number(functionAttr.match(/L(\d+)/)?.[1]??(l.id==="F.Cu"?0:l.id==="B.Cu"?100:Number(l.id.match(/In(\d+)/)?.[1]??1)));
  const apertures=new Map<number,Aperture>(),macros=new Map<string,string[]>(),objectAttributes:Record<string,string>=Object.create(null),apertureAttributes:Record<string,string>=Object.create(null),componentAttributes=new Map<string,{
    value:string;
    footprint:string;
    rotation:number
  }>();
  let unit=1,xi=2,xd=4,yi=2,yd=4,zero="L",absolute=true,x=0,y=0,ap=0,op=2,interp=1,single=false,region=false,contour:PcbPoint[]=[],contours:PcbPoint[][]=[],polarity:"dark"|"clear"="dark",sr={
    x:1,y:1,i:0,j:0
  },af:string|undefined,net:string|undefined,component:string|undefined,pin:string|undefined,seq=doc.layers.reduce((n,l)=>n+l.paths.length,0)+doc.pads.length,points=doc.layers.reduce((n,l)=>n+l.paths.reduce((m,p)=>m+p.points.length+(p.holes?.flat().length??0),0),0),primitives=seq+doc.drills.length,rotation=0,scale=1,mx=1,my=1;
  let polygonWork=0;
  const polygonSpend=(n=1)=>{if((polygonWork+=n)>2_000_000)throw Error("Model limit: PCB polygon complexity limit exceeded");};
  const nextId=()=>`g${doc.layers.indexOf(l)}-${seq++}`;
  const budget=(n:number)=>{
    points+=n;
    primitives++;
    if(points>PCB_LIMITS.points||primitives>PCB_LIMITS.primitives)throw Error("PCB geometry count limit exceeded");
  };
  let block:{paths:number;pads:number;drills:number}|undefined;
  const repeat=(fn:(dx:number,dy:number)=>void)=>fn(0,0);
  const flushRepeat=()=>{
    if(!block)return;
    const paths=l.paths.slice(block.paths),pads=doc.pads.slice(block.pads),drills=doc.drills.slice(block.drills),copies=sr.x*sr.y-1,n=paths.length+pads.length+drills.length,pts=paths.reduce((n,p)=>n+p.points.length+(p.holes?.flat().length??0),0)+pads.length+drills.length;
    if(primitives+n*copies>PCB_LIMITS.primitives||points+pts*copies>PCB_LIMITS.points)throw Error("PCB step-repeat limit exceeded");
    for(let a=0;a<sr.x;a++)for(let b=0;b<sr.y;b++)if(a||b){
      const dx=a*sr.i,dy=b*sr.j,map=([x,y]:PcbPoint):PcbPoint=>[x+dx,y+dy],ids=new Map<string,string>();
      for(const p of paths){const q={...p,id:nextId(),points:p.points.map(map),holes:p.holes?.map(h=>h.map(map))};ids.set(p.id,q.id);l.paths.push(q);if(l.kind==="outline")doc.outline.push(q.points);}
      for(const p of pads)doc.pads.push({...p,id:nextId(),at:map(p.at),sourcePath:p.sourcePath?ids.get(p.sourcePath):undefined});
      for(const p of drills)doc.drills.push({...p,id:nextId(),at:map(p.at),end:p.end?map(p.end):undefined});
    }
    primitives+=n*copies;points+=pts*copies;block=undefined;
  };
  const emit=(pts:PcbPoint[],width:number,filled=false,clear=polarity==="clear",holes?:PcbPoint[][],nonImaging=false):PcbPath[]=>{
    const paths:PcbPath[]=[];
    repeat((dx,dy)=>{
      budget(pts.length+(holes?.reduce((n,h)=>n+h.length,0)??0));
      const p:PcbPath={
        id:nextId(),nonImaging,points:pts.map(([x,y])=>[x+dx,y+dy]),width,holes:holes?.map(h=>h.map(([x,y]):PcbPoint=>[x+dx,y+dy])),closed:filled,filled,polarity:clear?"clear":"dark",net,component,apertureFunction:apertures.get(ap)?.function,attributes:{
          ...apertures.get(ap)?.attributes,...objectAttributes
        }
      };
      l.paths.push(p);
      paths.push(p);
      if(l.kind==="outline")doc.outline.push(p.points);
    });
    return paths;
  };
  const transform=(p:PcbPoint):PcbPoint=>{
    const a=rotation*Math.PI/180;
    return [scale*(p[0]*mx*Math.cos(a)-p[1]*my*Math.sin(a)),scale*(p[0]*mx*Math.sin(a)+p[1]*my*Math.cos(a))];
  };
  const aperturePolygon=(a:Aperture):PcbPoint[]=>{
    const [w,h=w,n=6,angle=0]=a.values;
    if(a.shape==="R")return ([[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2]] as PcbPoint[]).map(transform);
    if(a.shape==="O"){
      const r=Math.min(w,h)/2,dx=(w-h)/2,dy=(h-w)/2;
      return Array.from({
        length:64
      },(_,i):PcbPoint=>{
        const t=i*Math.PI/32;
        return transform([r*Math.cos(t)+(w>h?Math.sign(Math.cos(t))*dx:0),r*Math.sin(t)+(h>w?Math.sign(Math.sin(t))*dy:0)]);
      });
    }
    const steps=a.shape==="P"?Math.floor(h):64,ang=a.shape==="P"?n:angle;
    if(steps<3||steps>1024)throw Error("Invalid Gerber aperture polygon");
    return Array.from({
      length:steps
    },(_,i):PcbPoint=>transform([w/2*Math.cos(i*2*Math.PI/steps+ang*Math.PI/180),w/2*Math.sin(i*2*Math.PI/steps+ang*Math.PI/180)]));
  };
  const flash=(a:Aperture)=>{
    let sources:PcbPath[]=[],bounds:[number,number]=[0,0];
    if(l.kind==="drill"){
      if(a.shape!=="C"||a.values[1]||a.values[0]<=0)throw Error("Model limit: Gerber drill apertures must be solid circles");
      budget(1);doc.drills.push({id:nextId(),at:[x,y],diameter:a.values[0]*scale,plated:drillFunction?.[1].toLowerCase()!=="nonplated",span:drillSpan});return;
    }
    if(a.macro){
      const shapes=expandMacro(a.macro,a.values,unit);
      for(const shape of shapes)for(const point of shape.points){bounds[0]=Math.max(bounds[0],Math.abs(point[0])*2);bounds[1]=Math.max(bounds[1],Math.abs(point[1])*2);}
      const cells=paintPolygons(shapes.map(shape=>({rings:[shape.points,...shape.holes??[]],clear:shape.clear})),polygonSpend);
      for(const cell of cells){const pts=cell.points.map(p=>{const q=transform(p);return [x+q[0],y+q[1]] as PcbPoint;});const paths=emit(pts,0,true);if(!sources.length)sources=paths;}
    }else{
      const poly=aperturePolygon(a),pts=poly.map(([u,v]):PcbPoint=>[x+u,y+v]);
      bounds=[a.values[0],a.shape==="R"||a.shape==="O"?a.values[1]??a.values[0]:a.values[0]];
      const hole=a.values[a.shape==="C"?1:a.shape==="P"?3:2],holes=hole?[Array.from({length:65},(_,i):PcbPoint=>[x+hole*scale/2*Math.cos(i*Math.PI/32),y+hole*scale/2*Math.sin(i*Math.PI/32)])]:undefined;
      sources=emit(a.values[0]===0?[[x,y]]:[...pts,pts[0]],0,a.values[0]!==0,polarity==="clear",holes,a.values[0]===0);
    }
    if(l.kind==="copper"&&polarity==="dark"){
      let index=0;
      repeat((dx,dy)=>{
        budget(1);
        doc.pads.push({
          id:nextId(),number:pin??"",part:component,at:[x+dx,y+dy],size:[bounds[0]*scale,bounds[1]*scale],rotation,sourcePath:sources[index++]?.id,shape:a.shape==="C"?"circle":a.shape==="O"?"oval":a.shape==="P"?"polygon":a.macro?"custom":"rect",layers:[l.id],net,apertureFunction:a.function,attributes:{
            ...a.attributes,...objectAttributes
          }
        });
      });
    }
  };
  const finishContour=()=>{
    if(contour.length>2){
      if(contour.at(-1)![0]!==contour[0][0]||contour.at(-1)![1]!==contour[0][1])contour.push(contour[0]);
      contours.push(contour);
    }
    contour=[];
  };
  function* commands(){
    let start=0,count=0;
    while(start<text.length){
      if(++count>1_000_000)throw Error("PCB Gerber command count limit exceeded");
      while(start<text.length&&/\s/.test(text[start]))start++;
      if(start===text.length)return;
      const parameter=text[start]==="%",end=text.indexOf(parameter?"%":"*",start+(parameter?1:0));
      if(end<0||!parameter&&text.slice(start,end).includes("%"))throw Error("Malformed Gerber command stream");
      yield text.slice(start,end+1);start=end+1;
    }
  }
  if(!text.trim())throw Error("Malformed Gerber command stream");
  for(let token of commands()){
    token=token.trim();
    if(token.startsWith("%")){
      if(token.startsWith("%AM")){
        const [header,...body]=token.slice(1,-1).split("*").map(s=>s.trim()).filter(Boolean);
        macros.set(header.slice(2),body);
        continue;
      }
      for(const c of token.slice(1,-1).split("*").map(s=>s.trim()).filter(Boolean)){
        if(c.startsWith("FS")){
          const m=c.match(/^FS([LT])([AI])X(\d)(\d)Y(\d)(\d)$/);
          if(!m)throw Error("Unsupported Gerber coordinate format");
          zero=m[1];
          absolute=m[2]==="A";
          [xi,xd,yi,yd]=m.slice(3).map(Number);
          if(xi+xd>9||yi+yd>9)throw Error("Gerber coordinate format limit exceeded");
        }
        else if(c==="MOMM")unit=1;
        else if(c==="MOIN")unit=25.4;
        else if(c.startsWith("ADD")){
          const m=c.match(/^ADD(\d+)([A-Za-z_.$][\w.$]*)(?:,(.*))?$/);
          if(!m)throw Error("Invalid Gerber aperture");
          if(!["C","R","O","P"].includes(m[2])&&!macros.has(m[2]))throw Error("Undefined Gerber aperture macro");
          const vals=(m[3]??"").split("X").map(Number);
          if(!vals.length||vals.some(v=>!Number.isFinite(v))||!macros.has(m[2])&&(vals[0]<0||vals[0]===0&&m[2]!=="C"))throw Error("Invalid Gerber aperture size");
          const values=vals.map((v,i)=>macros.has(m[2])||m[2]==="P"&&(i===1||i===2)?v:v*unit);
          apertures.set(+m[1],{
            shape:m[2],values,function:af,attributes:{
              ...apertureAttributes
            },macro:macros.get(m[2])
          });
        }
        else if(c.startsWith("TF")){
          const [key,...v]=c.slice(2).split(",");
          l.attributes![key]=v.join(",");
        }
        else if(c.startsWith("TA")){
          const [key,...values]=c.slice(2).split(",");
          apertureAttributes[key]=values.join(",");
          if(key===".AperFunction")af=values.join(",");
        }
        else if(c.startsWith("TO")){
          const [key,...values]=c.slice(2).split(",");
          objectAttributes[key]=values.join(",");
          if(key===".N")net=values.join(",");
          if(key===".C")component=values[0];
          if(key===".P"){
            component=values[0];
            pin=values[1];
          }
          if(component){
            const props=componentAttributes.get(component)??{
              value:"",footprint:"",rotation:0
            };
            if(key===".CVal")props.value=values.join(",");
            if(key===".CFtp")props.footprint=values.join(",");
            if(key===".CRot")props.rotation=+values[0]||0;
            componentAttributes.set(component,props);
          }
        }
        else if(c.startsWith("TD")){
          const key=c.slice(2);
          if(key){
            delete objectAttributes[key];
            delete apertureAttributes[key];
          }else{
            for(const k of Object.keys(objectAttributes))delete objectAttributes[k];
            for(const k of Object.keys(apertureAttributes))delete apertureAttributes[k];
          }
          if(!key||key===".N")net=undefined;
          if(!key||key===".C")component=undefined;
          if(!key||key===".P")pin=undefined;
          if(!key||key===".AperFunction")af=undefined;
        }
        else if(c==="LPD")polarity="dark";
        else if(c==="LPC")polarity="clear";
        else if(c.startsWith("SR")){
          flushRepeat();
          if(c==="SR")sr={
            x:1,y:1,i:0,j:0
          };
          else{
            const m=c.match(/^SRX(\d+)Y(\d+)I([\d+.-]+)J([\d+.-]+)$/);
            if(!m)throw Error("Invalid Gerber step-repeat");
            sr={
              x:+m[1],y:+m[2],i:+m[3]*unit,j:+m[4]*unit
            };
            if(sr.x<1||sr.y<1||!Number.isFinite(sr.i)||!Number.isFinite(sr.j)||sr.x*sr.y>PCB_LIMITS.primitives)throw Error("PCB step-repeat limit exceeded");
            block={paths:l.paths.length,pads:doc.pads.length,drills:doc.drills.length};
          }
        }
        else if(c.startsWith("LM")){
          mx=c.includes("X")?-1:1;
          my=c.includes("Y")?-1:1;
        }else if(c.startsWith("LR"))rotation=+c.slice(2);
        else if(c.startsWith("LS"))scale=+c.slice(2);
        else if(c==="IPPOS"){}
        else if(c.startsWith("IP"))throw Error("Negative Gerber images are not supported");
        else if(!/^(IN|LN|ASAXBY|OFA0B0|SFA1B1)/.test(c))throw Error(`Unsupported Gerber parameter: ${c.slice(0,32)}`);
      }
      continue;
    }
    const c=token.replace(/\s/g,"").replace(/\*$/,"");
    if(/^G0?4/.test(c))continue;
    if(/^M0?[02]$/.test(c)){flushRepeat();break;}
    for(const m of c.matchAll(/G0*(\d+)/g)){
      const g=+m[1];
      if(g>=1&&g<=3)interp=g;
      else if(g===36){
        region=true;
        contour=[];
        contours=[];
      }else if(g===37){
        finishContour();
        for(const pts of contours)emit(pts,0,true);
        contours=[];
        region=false;
      }else if(g===74)single=true;
      else if(g===75)single=false;
      else if(g===70)unit=25.4;
      else if(g===71)unit=1;
      else if(g===90)absolute=true;
      else if(g===91)absolute=false;
      else if(g!==54)throw Error(`Unsupported Gerber G${g}`);
    }
    const ds=[...c.matchAll(/D0*(\d+)/g)];
    for(const m of ds){
      const n=+m[1];
      if(n>=10)ap=n;
      else op=n;
    }
    if(!/[XYIJ]/.test(c)&&!ds.some(m=>+m[1]===3))continue;
    const field=(key:string,i=xi,d=xd)=>numberField(c.match(new RegExp(`${key}([+-]?[\\d.]+)`))?.[1],i,d,zero,unit),xx=field("X"),yy=field("Y",yi,yd),end:PcbPoint=[xx===undefined?x:absolute?xx:x+xx,yy===undefined?y:absolute?yy:y+yy];
    if(end.some(v=>!Number.isFinite(v)||Math.abs(v)>PCB_LIMITS.coordinate))throw Error("PCB coordinate limit exceeded");
    if(op===2){
      if(region){
        finishContour();
        contour=[end];
      }
    }else if(op===3){
      x=end[0];
      y=end[1];
      const a=apertures.get(ap);
      if(!a)throw Error("Undefined Gerber aperture");
      flash(a);
    }else if(op===1){
      let pts:PcbPoint[]=[[x,y],end];
      if(interp!==1){
        const ii=field("I")??0,jj=field("J",yi,yd)??0;
        let center:PcbPoint=[x+ii,y+jj];
        if(single&&Math.hypot(end[0]-x,end[1]-y)<1e-10){pts=[[x,y],end];}
        else if(single){
          const candidates=[-1,1].flatMap(sx=>[-1,1].map(sy=>[x+Math.abs(ii)*sx,y+Math.abs(jj)*sy] as PcbPoint));
          const sweep=(cc:PcbPoint)=>{
            let v=Math.atan2(end[1]-cc[1],end[0]-cc[0])-Math.atan2(y-cc[1],x-cc[0]);
            if(interp===2){while(v>0)v-=2*Math.PI;}else while(v<0)v+=2*Math.PI;
            return Math.abs(v);
          };
          const valid=candidates.filter(cc=>Math.abs(Math.hypot(x-cc[0],y-cc[1])-Math.hypot(end[0]-cc[0],end[1]-cc[1]))<0.02&&sweep(cc)<=Math.PI/2+1e-7).sort((a,b)=>sweep(a)-sweep(b));
          if(!valid.length)throw Error("Invalid single-quadrant Gerber arc");
          center=valid[0];
        }
        if(!single||Math.hypot(end[0]-x,end[1]-y)>=1e-10)pts=arcPoints([x,y],end,center,interp===2);
      }
      if(region){
        if(!contour.length)contour.push([x,y]);
        contour.push(...pts.slice(1));
        if(contour.length>PCB_LIMITS.points)throw Error("PCB geometry count limit exceeded");
      }else{
        const a=apertures.get(ap);
        if(!a)throw Error("Undefined Gerber aperture");
        if(l.kind==="drill"){
          if(a.shape!=="C"||a.values[1]||interp!==1||a.values[0]<=0)throw Error("Model limit: Gerber drill routing must use linear solid-circle apertures");
          budget(2);doc.drills.push({id:nextId(),at:[x,y],end,diameter:a.values[0]*scale,plated:drillFunction?.[1].toLowerCase()!=="nonplated",span:drillSpan});
        }else if(a.shape==="C"&&!a.values[1])emit(pts,a.values[0]*scale,false,polarity==="clear",undefined,a.values[0]===0);
        else{
          if(a.macro||a.values[a.shape==="C"?1:a.shape==="P"?3:2])throw Error("Model limit: Gerber drawing with holed or macro apertures is not supported");
          const shapes=a.macro?expandMacro(a.macro,a.values,unit).filter(s=>!s.clear).map(s=>s.points.map(transform)):[aperturePolygon(a)];
          for(const shape of shapes)for(let i=1;i<pts.length;i++){
            const polygon=convexHull([...shape.map(([x,y]):PcbPoint=>[x+pts[i-1][0],y+pts[i-1][1]]),...shape.map(([x,y]):PcbPoint=>[x+pts[i][0],y+pts[i][1]])]);
            emit(polygon,0,true);
          }
        }
      }
    }else throw Error("Invalid Gerber operation");
    x=end[0];
    y=end[1];
  }
  flushRepeat();
  if(region)throw Error("Unclosed Gerber region");
  const known=new Set(doc.parts.map(p=>p.ref)),pins=new Map<string,string[]>();
  for(const p of doc.pads)if(p.part){const group=pins.get(p.part)??[];group.push(p.id);pins.set(p.part,group);if(!known.has(p.part)){
    known.add(p.part);doc.parts.push({ref:p.part,value:componentAttributes.get(p.part)?.value??"",footprint:componentAttributes.get(p.part)?.footprint??"",side:l.side==="bottom"?"bottom":"top",position:p.at,rotation:componentAttributes.get(p.part)?.rotation??0,pins:group});
  }}
  for(const part of doc.parts)part.pins=pins.get(part.ref)??[];
  doc.outline=stitchPcbOutline(doc.outline);
  indexPcbNets(doc);
  return assertPcb(doc);
}
export function parseExcellon(text:string,name="board.drl",doc=emptyPcb(name)):PcbDocument {
  checkPcbText(text);
  doc.yAxis="up";
  const tools=new Map<number,number>();
  let unit=1,integer=3,decimal=3,zero="L",tool=0,x=0,y=0,absolute=true,route=false,down=false,count=0;
  const format=text.match(/(?:FILE_FORMAT|FORMAT)\s*[=:]\s*(\d)[:.](\d)/i);
  if(format){
    integer=+format[1];
    decimal=+format[2];
  }
  const add=(at:PcbPoint,end?:PcbPoint)=>{
    if(++count>PCB_LIMITS.primitives)throw Error("PCB drill count limit exceeded");
    const diameter=tools.get(tool);
    if(!diameter)throw Error("Undefined Excellon drill tool");
    doc.drills.push({
      id:`d${doc.drills.length}`,at,diameter,end,plated:!/npth|non.?plated/i.test(name)
    });
  };
  for(const raw of text.split(/[\r\n]+/)){
    const c=raw.trim().toUpperCase();
    if(!c||c.startsWith(";"))continue;
    if(/^(INCH|METRIC)/.test(c)){
      unit=c.startsWith("INCH")?25.4:1;
      if(!format){
        integer=unit===1?3:2;
        decimal=unit===1?3:4;
      }
      if(c.includes("TZ"))zero="L";
      else if(c.includes("LZ"))zero="T";
      const fmt=c.match(/(0+)\.(0+)/);
      if(fmt){
        integer=fmt[1].length;
        decimal=fmt[2].length;
      }
      continue;
    }
    if(c==="M71"){
      unit=1;
      continue;
    }
    if(c==="M72"){
      unit=25.4;
      continue;
    }
    if(c==="G90"){
      absolute=true;
      continue;
    }
    if(c==="G91"||c==="ICI,ON"){
      absolute=false;
      continue;
    }
    if(c==="ICI,OFF"){
      absolute=true;
      continue;
    }
    const t=c.match(/^T(\d+)/);
    if(t){
      tool=+t[1];
      const diameter=c.match(/C([\d.]+)/)?.[1];
      if(diameter)tools.set(tool,+diameter*unit);
      continue;
    }
    if(/^M(?:30|00)$/.test(c))break;
    if(c==="M15"){
      down=true;
      continue;
    }
    if(c==="M16"){
      down=false;
      continue;
    }
    const repeat=c.match(/^R(\d+)(.*)/);
    if(repeat){
      const n=+repeat[1];
      if(n+count>PCB_LIMITS.primitives)throw Error("PCB drill repeat limit exceeded");
      const dx=numberField(repeat[2].match(/X([+\d.-]+)/)?.[1],integer,decimal,zero,unit)??0,dy=numberField(repeat[2].match(/Y([+\d.-]+)/)?.[1],integer,decimal,zero,unit)??0;
      for(let i=0;i<n;i++){
        x+=dx;
        y+=dy;
        add([x,y]);
      }
      continue;
    }
    if(/G0?[01](?=[XY]|$)/.test(c))route=true;
    if(/G0?5(?=[XY]|$)/.test(c))route=false;
    if(/G0?[23]/.test(c))throw Error("Excellon arc routing is not supported");
    if(!/[XY]/.test(c))continue;
    const pos=(s:string):PcbPoint=>{
      const xx=numberField(s.match(/X([+\d.-]+)/)?.[1],integer,decimal,zero,unit),yy=numberField(s.match(/Y([+\d.-]+)/)?.[1],integer,decimal,zero,unit);
      return [xx===undefined?x:absolute?xx:x+xx,yy===undefined?y:absolute?yy:y+yy];
    };
    if(c.includes("G85")){
      const [a,b]=c.split("G85"),start=pos(a);
      x=start[0];
      y=start[1];
      const end=pos(b);
      add(start,end);
      [x,y]=end;
      continue;
    }
    if(/G0?[01](?=[XY]|$)/.test(c))route=true;
    if(/G0?5(?=[XY]|$)/.test(c))route=false;
    if(/G0?[23]/.test(c))throw Error("Excellon arc routing is not supported");
    const end=pos(c);
    if(route){
      if(down)add([x,y],end);
    }else add(end);
    [x,y]=end;
  }
  pcbLayer(doc,"Drill","drill");
  return assertPcb(doc);
}
async function boundedInflate(data:Uint8Array,expected:number):Promise<ArrayBuffer>{
  const stream=new Blob([data as BlobPart]).stream().pipeThrough(compressionFeature("DecompressionStream", "deflate-raw")),reader=stream.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const r=await reader.read();
      if(r.done)break;
      size+=r.value.length;
      if(size>expected||size>PCB_LIMITS.bytes){
        await reader.cancel();
        throw Error("PCB ZIP expansion limit exceeded");
      }
      chunks.push(r.value);
    }
  }finally{
    reader.releaseLock();
  }
  if(size!==expected)throw Error("Invalid PCB ZIP size");
  const out=new Uint8Array(size);
  let offset=0;
  for(const c of chunks){
    out.set(c,offset);
    offset+=c.length;
  }
  return out.buffer;
}
export function pcbZipCrc(data:Uint8Array):number {
  let crc=0xffffffff;
  for(const byte of data){
    crc^=byte;
    for(let b=0;b<8;b++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}
export async function unzipFabrication(file:SourceFile, accept:(name:string)=>boolean=name=>FAB_EXTENSIONS.some(e=>e!==".zip"&&name.toLowerCase().endsWith(e)), preservePaths=false):Promise<SourceFile[]>{
  if(file.data.byteLength>PCB_LIMITS.totalBytes)throw Error("PCB ZIP size limit exceeded");
  const v=new DataView(file.data),bytes=new Uint8Array(file.data);
  let end=-1;
  for(let i=v.byteLength-22;i>=Math.max(0,v.byteLength-65557);i--)if(v.getUint32(i,true)===0x06054b50){
    end=i;
    break;
  }
  if(end<0)throw Error("Invalid PCB ZIP directory");
  const n=v.getUint16(end+10,true),start=v.getUint32(end+16,true),directorySize=v.getUint32(end+12,true);
  if(n>PCB_LIMITS.files||start+directorySize>end||v.getUint16(end+4,true)!==0||v.getUint16(end+6,true)!==0)throw Error("PCB ZIP limits exceeded");
  let offset=start,total=0;
  const out:SourceFile[]=[];
  for(let i=0;i<n;i++){
    if(offset+46>v.byteLength||v.getUint32(offset,true)!==0x02014b50)throw Error("Invalid PCB ZIP entry");
    const flags=v.getUint16(offset+8,true),method=v.getUint16(offset+10,true),compressed=v.getUint32(offset+20,true),size=v.getUint32(offset+24,true),nl=v.getUint16(offset+28,true),el=v.getUint16(offset+30,true),cl=v.getUint16(offset+32,true),local=v.getUint32(offset+42,true),name=new TextDecoder().decode(bytes.subarray(offset+46,offset+46+nl));
    offset+=46+nl+el+cl;
    total+=size;
    if(size>PCB_LIMITS.bytes||total>PCB_LIMITS.totalBytes||flags&1)throw Error("PCB ZIP expansion limit exceeded");
    if(local+30>v.byteLength||v.getUint32(local,true)!==0x04034b50)throw Error("Invalid PCB ZIP local entry");
    const begin=local+30+v.getUint16(local+26,true)+v.getUint16(local+28,true);
    if(begin+compressed>start)throw Error("Invalid PCB ZIP data range");
    if(name.endsWith("/")||!accept(name))continue;
    const data=bytes.slice(begin,begin+compressed);
    if(method!==0&&method!==8)throw Error("Unsupported PCB ZIP compression");
    const decoded=method===0?data.buffer:await boundedInflate(data,size);
    if(decoded.byteLength!==size)throw Error("Invalid PCB ZIP size");
    if(pcbZipCrc(new Uint8Array(decoded))!==v.getUint32(offset-(46+nl+el+cl)+16,true))throw Error("Invalid PCB ZIP checksum");
    out.push({
      name:preservePaths?name:name.split(/[\\/]/).at(-1)!,data:decoded
    });
  }
  if(!out.length)throw Error("No fabrication files in ZIP");
  return out;
}
export async function importFabrication(files:SourceFile[]):Promise<PcbDocument>{
  if(!files.length||files.length>PCB_LIMITS.files)throw Error("PCB file count limit exceeded");
  let all:SourceFile[]=[],total=0;
  for(const f of files){
    if(f.data.byteLength>PCB_LIMITS.bytes)throw Error("PCB input size limit exceeded");
    const fs=f.name.toLowerCase().endsWith(".zip")?await unzipFabrication(f):[f];
    for(const file of fs){
      total+=file.data.byteLength;
      if(total>PCB_LIMITS.totalBytes||all.length>=PCB_LIMITS.files)throw Error("PCB input size limit exceeded");
      all.push(file);
    }
  }
  const doc=emptyPcb(files[0].name.replace(/\.[^.]+$/,""));
  for(const f of all){
    const text=new TextDecoder().decode(f.data);
    if(/^\s*M48/m.test(text)||detectPcbLayer(f.name)==="Drill"&&!text.includes("%FS"))parseExcellon(text,f.name,doc);
    else parseGerber(text,f.name,doc);
  }
  return assertPcb(doc);
}
export const gerberImporter:Importer={
  id:"gerber",label:"Gerber / Excellon / fabrication ZIP",extensions:FAB_EXTENSIONS,status:"ready",notes:"Select fabrication layers and drills together, or a ZIP. X2 attributes are retained.",async import(file){
    return {
      kind:"pcb-document",document:await importFabrication([file])
    };
  },async importFiles(files){
    return {
      kind:"pcb-document",document:await importFabrication(files)
    };
  }
};
