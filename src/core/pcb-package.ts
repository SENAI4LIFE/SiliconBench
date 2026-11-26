import { pcbSubstrate } from "./board-substrate.ts";
import { assertPcb, pcbForScreen, pcbBounds, type PcbDocument } from "./pcb.ts";
import type {
  BoardPackage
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
    units:"mm",thickness:doc.thickness,outline:doc.outline.length?doc.outline:[[[bbox[0],bbox[1]],[bbox[0]+bbox[2],bbox[1]],[bbox[0]+bbox[2],bbox[1]+bbox[3]],[bbox[0],bbox[1]+bbox[3]],[bbox[0],bbox[1]]]],bbox,footprints:doc.parts.map(p=>({
      reference:p.ref,value:p.value,library:p.footprint,x:p.position[0],y:p.position[1],rotation:-p.rotation,side:p.side==="bottom"?"back":"front",pads:p.pins.flatMap(id=>{ const pad=padsById.get(id); return pad?[pad]:[]; }).map(pad=>({
        number:pad.number,x:pad.at[0],y:pad.at[1],width:pad.size[0],height:pad.size[1],rotation:-pad.rotation,shape:pad.shape,net:pad.net
      })),bbox:[p.position[0]-1,p.position[1]-1,2,2]
    })),tracks:doc.layers.filter(l=>l.kind==="copper").flatMap(l=>l.paths.filter(p=>!p.filled).flatMap(p=>p.points.slice(1).map((point,i)=>({
      x1:p.points[i][0],y1:p.points[i][1],x2:point[0],y2:point[1],width:p.width,layer:l.id,net:p.net
    })))),nets:Object.keys(doc.nets),silk:doc.layers.filter(l=>l.kind==="silk").flatMap(l=>l.texts.map(t=>({
      x:t.at[0],y:t.at[1],text:t.text,size:t.size,side:l.side==="bottom"?"back" as const:"front" as const
    })))
  },{
    id,name:doc.name, substrate: pcbSubstrate(doc, bbox[0] - 2, bbox[1] - 2, 10)
  });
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
