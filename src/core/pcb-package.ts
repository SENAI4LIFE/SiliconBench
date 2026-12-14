import { pcbSubstrate } from "./board-substrate.ts";
import { assertPcb, partBodyCorners, partConfidence, pcbForScreen, pcbBounds, type PcbDocument, type PcbPart, type PcbPoint } from "./pcb.ts";
import type {
  Block3D, BoardPackage
}
from "./board.ts";
import type {
  PartDef, PinDef
}
from "../circuit/catalog.ts";
import { geometryToBoard } from "../importers/kicad-pcb.ts";
export function pcbToBoard(doc:PcbDocument):BoardPackage {
  const original=assertPcb(doc);
  doc=pcbForScreen(doc);
  const padsById=new Map(doc.pads.map(p=>[p.id,p])),bbox=pcbBounds(doc),id="imported-"+crypto.randomUUID();
  const board=geometryToBoard({
    units:"mm",thickness:doc.thickness,outline:doc.outline.length?doc.outline:[[[bbox[0],bbox[1]],[bbox[0]+bbox[2],bbox[1]],[bbox[0]+bbox[2],bbox[1]+bbox[3]],[bbox[0],bbox[1]+bbox[3]],[bbox[0],bbox[1]]]],bbox,footprints:doc.parts.filter(p=>p.confidence!=="decorative").map(p=>({
      reference:p.ref,value:p.value,library:p.footprint,x:p.position[0],y:p.position[1],rotation:-p.rotation,side:p.side==="bottom"?"back":"front",pads:p.pins.flatMap(id=>{ const pad=padsById.get(id); return pad?[pad]:[]; }).map(pad=>({
        number:pad.number,x:pad.at[0],y:pad.at[1],width:pad.size[0],height:pad.size[1],rotation:-pad.rotation,shape:pad.shape,net:pad.net
      })),bbox:bodyBox(p)
    })),tracks:doc.layers.filter(l=>l.kind==="copper").flatMap(l=>l.paths.filter(p=>!p.filled).flatMap(p=>p.points.slice(1).map((point,i)=>({
      x1:p.points[i][0],y1:p.points[i][1],x2:point[0],y2:point[1],width:p.width,layer:l.id,net:p.net
    })))),nets:Object.keys(doc.nets),silk:doc.layers.filter(l=>l.kind==="silk").flatMap(l=>l.texts.map(t=>({
      x:t.at[0],y:t.at[1],text:t.text,size:t.size,side:l.side==="bottom"?"back" as const:"front" as const
    })))
  },{
    id,name:doc.name, substrate: pcbSubstrate(doc, bbox[0] - 2, bbox[1] - 2, 10)
  });
  board.def.model3d={...board.def.model3d,blocks:partBlocks(doc,bbox)};
  board.pcbDocument=original;
  board.def.clock={
    pin:"PCB_INSPECTION",name:""
  };
  return board;
}
export function importedCircuitPart(board:BoardPackage):PartDef {
  const d=pcbForScreen(assertPcb(board.pcbDocument!)),padsById=new Map(d.pads.map(p=>[p.id,p])),[x,y,w,h]=pcbBounds(d),k=2.54,pins:PinDef[]=[],nets=new Map<string,string[]>();
  for(const part of d.parts.filter(p=>/^(J|P|CN)/i.test(p.ref)||/header|connector|pinheader|socket/i.test(p.footprint)))for(const pad of part.pins.flatMap(id=>{ const p=padsById.get(id); return p?[p]:[]; })){
    const name=pad.net??"",ground=/^(?:GND|AGND|DGND|PGND|VSS|GROUND)(?:$|[_/])/i.test(name),power=/^(?:VCC|VDD|VDC|VBAT|VIN|[+]?(?:\d+(?:[.]\d+)?V|\d+V\d+))(?:$|[_/])/i.test(name),id=`${part.ref}.${pad.number || pad.id}`;
    if(pins.some(p=>p.id===id))continue;
    pins.push({
      id,label:name?`${id} ${name}`:id,x:(pad.at[0]-x)/k,y:(pad.at[1]-y)/k,kind:ground?"ground":power?"power":"passive",...(ground?{
        power:0 as const
      }:{})
    });
    if(pad.net){
      const group=nets.get(pad.net)??[];
      group.push(id);
      nets.set(pad.net,group);
    }
  }
  return {
    type:board.def.id,name:board.def.name,category:"boards",family:"Imported PCBs",role:"board",simulation:"placement only",w:w/k,h:h/k,pins,style:{
      color:"#24553a",headers:[],components:[],silk:[],substrate:pcbSubstrate(d,x,y,1/k)
    },groups:[...nets.values()].filter(g=>g.length>1),note:"Imported PCBs can be inspected and traced. Only digital logic would be simulated when parts are mapped; analog and power circuits are not simulated."
  };
}

const FINISH:Record<string,string>={cylinder:"metal","socket-lga":"metal","connector-stacked":"metal","slot-dimm":"black","slot-pcie":"black"};
function bodyBox(p:PcbPart):[number,number,number,number]{
  if(!p.body)return [p.position[0]-1,p.position[1]-1,2,2];
  const pts=[p.body,...p.body.stack??[]].flatMap(b=>partBodyCorners(p,b)),xs=pts.map(q=>q[0]),ys=pts.map(q=>q[1]);
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)];
}
/** 3D blocks in board units (0.1 mm, 2 mm margin), as geometryToBoard lays out the art. */
export function partBlocks(doc:PcbDocument,bbox:[number,number,number,number],k=10,margin=2):Block3D[]{
  const X=(x:number)=>+((x-bbox[0]+margin)*k).toFixed(2),Y=(y:number)=>+((y-bbox[1]+margin)*k).toFixed(2),r=(n:number)=>+n.toFixed(2);
  return doc.parts.flatMap(p=>{
    const confidence=partConfidence(p),side=p.side;
    if(!p.body){
      if(side!=="top"||/^(R|C|L|FB)\d/.test(p.ref))return [];
      const [x,y,w,h]=bodyBox(p);
      return [{rect:[X(x),Y(y),r(w*k),r(h*k)],heightMm:/^(J|P|CN|SW)\d/.test(p.ref)?6:1.2,finish:/^SW\d/.test(p.ref)?"metal":"black",confidence,side,...(p.ref?{part:p.ref.slice(0,80)}:{})}];
    }
    return [p.body,...p.body.stack??[]].filter(b=>b.height>0||confidence==="decorative").map(b=>{
      const [[ax,ay],,[cx,cy]]=partBodyCorners(p,b) as PcbPoint[],mx=(ax+cx)/2,my=(ay+cy)/2,shape=b.shape??(b===p.body?undefined:p.body!.shape);
      return {rect:[r(X(mx)-b.size[0]*k/2),r(Y(my)-b.size[1]*k/2),r(b.size[0]*k),r(b.size[1]*k)],heightMm:Math.max(0.05,b.height),finish:confidence==="decorative"?"grey":FINISH[shape??""]??(/^SW\d/.test(p.ref)?"metal":"black"),
        ...(p.rotation?{rotation:+(((p.rotation%360)+360)%360).toFixed(3)}:{}),side,...("z" in b&&b.z?{zMm:b.z}:{}),...(shape&&shape!=="box"?{shape}:{}),confidence,...(p.ref?{part:p.ref.slice(0,80)}:{})} as Block3D;
    });
  });
}
