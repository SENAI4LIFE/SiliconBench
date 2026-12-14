import { test } from "node:test";
import assert from "node:assert/strict";
import { PcbView } from "../../src/ui/pcb-view/view.ts";
import { emptyPcb, pcbLayer, indexPcbNets } from "../../src/core/pcb.ts";
import { addTranslations, getLang, translationIn } from "../../src/ui/i18n.ts";
import { PCB_SCOPE } from "../../src/ui/pcb-view/translations.ts";
type Handler=(event:Record<string,unknown>)=>void;
class Element {
  value="";
  checked=true;
  textContent="";
  className="";
  dataset:Record<string,string>={};
  children:Element[]=[];
  fields=new Map<string,Element>();
  events=new Map<string,Handler>();
  attributes=new Map<string,string>();
  clientWidth=360;
  clientHeight=360;
  width=0;
  height=0;
  innerHTML="";
  classList={
    add:()=>{}
  };
  onclick?:Handler;
  oninput?:Handler;
  onchange?:Handler;
  coordinates:number[][]=[];
  context=new Proxy({},{
    get:(_target,key)=> (...args:unknown[])=>{
      if(["setTransform","fillRect","clearRect","arc","moveTo","lineTo","translate","rotate"].includes(String(key)))this.coordinates.push(args.filter((v):v is number=>typeof v==="number"));
      return undefined;
    }
  });
  querySelector(selector:string){
    if(!this.fields.has(selector))this.fields.set(selector,new Element());
    return this.fields.get(selector)!;
  }
  querySelectorAll(selector:string){
    const key=selector.match(/^\[data-([\w-]+)\]$/)?.[1];
    if(!key)return [];
    const values=[...this.innerHTML.matchAll(new RegExp(`data-${key}="([^"]+)"`,"g"))].map(m=>m[1]);
    return values.map(value=>{
      const el=this.querySelector(`${selector}=${value}`);
      el.dataset[key]=value;
      return el;
    });
  }
  getContext(){
    return this.context;
  }
  setAttribute(key:string,value:string){
    this.attributes.set(key,value);
  }
  addEventListener(name:string,handler:Handler){
    this.events.set(name,handler);
  }
  getBoundingClientRect(){
    return {
      left:0,top:0,width:360,height:360
    };
  }
  setPointerCapture(){}
  append(el:Element){
    this.children.push(el);
  }
  replaceChildren(){
    this.children=[];
  }
  fire(name:string,event:Record<string,unknown>={}){
    this.events.get(name)?.({
      preventDefault(){},stopPropagation(){},currentTarget:this,...event
    });
  }
  click(){
    this.onclick?.({
      currentTarget:this
    });
  }
}
test("PCB canvas controller renders on phones, traces named nets, measures, flips, pans, zooms and disposes",()=>{
  const globals=["document","ResizeObserver","devicePixelRatio","requestAnimationFrame","cancelAnimationFrame","Path2D"] as const,old=new Map(globals.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)])),frames=new Map<number,()=>void>();
  let frame=0,disconnected=false;
  const install=(key:string,value:unknown)=>Object.defineProperty(globalThis,key,{
    value,configurable:true,writable:true
  });
  install("document",{
    createElement:()=>new Element()
  });
  install("devicePixelRatio",2);
  install("ResizeObserver",class{
    observe(){}
    disconnect(){
      disconnected=true;
    }
  });
  install("requestAnimationFrame",(cb:()=>void)=>{
    frames.set(++frame,cb);
    return frame;
  });
  install("cancelAnimationFrame",(id:number)=>frames.delete(id));
  install("Path2D",class{
    moveTo(){}
    lineTo(){}
    closePath(){}
    arc(){}
  });
  const flush=()=>{
    const todo=[...frames.values()];
    frames.clear();
    todo.forEach(fn=>fn());
  };
  try {
    const doc=emptyPcb();
    pcbLayer(doc,"F.Cu").paths.push({
      id:"one",points:[[0,0],[10,0]],width:1,net:"GND"
    },{
      id:"two",points:[[10,0],[10,10]],width:1,net:"GND"
    });
    doc.parts.push({
      ref:"J1",value:"HEADER",footprint:"2x1",position:[5,0],rotation:0,side:"top",pins:[]
    });
    indexPcbNets(doc);
    const lang=getLang(),metadata={top:translationIn("top",lang),copper:translationIn("copper",lang)},payload='<img src=x onerror="alert(1)">';
    addTranslations(lang,{top:payload,copper:payload});
    const root=new Element(),view=new PcbView(root as unknown as HTMLElement,doc),canvas=root.querySelector("canvas");
    addTranslations(lang,metadata);
    assert.ok(!root.innerHTML.includes(payload));assert.ok(root.innerHTML.includes("&lt;img"));
    flush();
    assert.ok(root.innerHTML.includes(PCB_SCOPE));
    assert.equal(canvas.width,720);
    assert.ok(canvas.coordinates.flat().every(Number.isFinite));
    const state=view as unknown as {
      cx:number;
      cy:number;
      scale:number;
      flip:boolean;
      highlighted:Set<string>;
      world(x:number,y:number):[number,number]
    };
    const px=180+(5-state.cx)*state.scale,py=180-state.cy*state.scale;
    canvas.fire("pointerdown",{
      pointerId:1,clientX:px,clientY:py
    });
    canvas.fire("pointerup",{
      pointerId:1,clientX:px,clientY:py
    });
    assert.deepEqual([...state.highlighted].sort(),["one","two"]);
    const before=state.world(100,100);
    canvas.fire("wheel",{
      clientX:100,clientY:100,deltaY:-200
    });
    const after=state.world(100,100);
    assert.ok(Math.hypot(before[0]-after[0],before[1]-after[1])<1e-9);
    root.querySelector("[data-flip]").click();
    assert.equal(state.flip,true);
    assert.equal(root.querySelector("[data-flip]").attributes.get("aria-pressed"),"true");
    const cx=state.cx;
    canvas.fire("pointerdown",{
      pointerId:1,clientX:100,clientY:100
    });
    canvas.fire("pointermove",{
      pointerId:1,clientX:130,clientY:100
    });
    canvas.fire("pointerup",{
      pointerId:1,clientX:130,clientY:100
    });
    assert.ok(state.cx>cx);
    root.querySelector("[data-measure]").click();
    for(const x of [100,200]){
      canvas.fire("pointerdown",{
        pointerId:1,clientX:x,clientY:100
      });
      canvas.fire("pointerup",{
        pointerId:1,clientX:x,clientY:100
      });
    }
    assert.match(root.querySelector("[data-status]").textContent,/^[\d.]+ mm$/);
    const unit=root.querySelector("[data-unit]");
    unit.value="inch";
    unit.onchange?.({
      target:unit
    });
    assert.match(root.querySelector("[data-status]").textContent,/ inch$/);
    root.querySelector("[data-measure]").click();
    const search=root.querySelector("[data-search]");
    search.value="j1";
    search.oninput?.({
      target:search
    });
    assert.equal(root.querySelector("[data-search-results]").children.length,1);
    root.querySelector("[data-search-results]").children[0].click();
    assert.equal(state.cx,5);
    search.value="gnd";
    search.oninput?.({target:search});
    root.querySelector("[data-search-results]").children[0].click();
    assert.deepEqual([...state.highlighted].sort(),["one","two"]);
    root.querySelector("[data-measure]").click();
    canvas.fire("keydown",{key:"Enter"});
    canvas.fire("keydown",{key:"ArrowRight"});
    canvas.fire("keydown",{key:"Enter"});
    assert.match(root.querySelector("[data-status]").textContent,/^[\d.]+ inch$/);
    flush();
    assert.ok(canvas.coordinates.flat().every(Number.isFinite));
    view.dispose();
    assert.ok(disconnected);
    assert.equal(frames.size,0);
  } finally {
    for(const key of globals){
      const descriptor=old.get(key);
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);
      else Reflect.deleteProperty(globalThis,key);
    }
  }
});
test("PCB canvas colours parts by confidence, filters them and centres a part named by the docs",()=>{
  const globals=["document","ResizeObserver","devicePixelRatio","requestAnimationFrame","cancelAnimationFrame","Path2D"] as const,old=new Map(globals.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)])),frames=new Map<number,()=>void>();
  let frame=0;
  const install=(key:string,value:unknown)=>Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  install("document",{createElement:()=>new Element()});
  install("devicePixelRatio",1);
  install("ResizeObserver",class{observe(){}disconnect(){}});
  install("requestAnimationFrame",(cb:()=>void)=>{frames.set(++frame,cb);return frame;});
  install("cancelAnimationFrame",(id:number)=>frames.delete(id));
  install("Path2D",class{moveTo(){}lineTo(){}closePath(){}arc(){}});
  const flush=()=>{const todo=[...frames.values()];frames.clear();todo.forEach(fn=>fn());};
  try {
    const doc=emptyPcb();
    pcbLayer(doc,"F.Cu").paths.push({id:"one",points:[[0,0],[1,0]],width:0.2,net:"GND"});
    doc.parts.push(
      {confidence:"measured",ref:"U1",value:"MCU",footprint:"QFN",position:[20,10],rotation:30,side:"top",pins:[],body:{size:[5,5],height:1}},
      {confidence:"region",ref:"Q4",value:"",footprint:"",position:[60,40],rotation:0,side:"bottom",pins:[],body:{size:[4,2],height:1.2}},
      {confidence:"decorative",ref:"",value:"",footprint:"Logo",position:[80,5],rotation:0,side:"top",pins:[],body:{size:[6,6],height:0.05}}
    );
    indexPcbNets(doc);
    const root=new Element(),view=new PcbView(root as unknown as HTMLElement,doc);
    flush();
    for(const level of ["measured","region","decorative"])assert.ok(root.innerHTML.includes(`data-confidence="${level}"`));
    const state=view as unknown as {cx:number;cy:number;scale:number;flip:boolean;selectedPart?:{ref:string};world(x:number,y:number):[number,number];shownConfidence:Record<string,boolean>;showParts:boolean};
    assert.equal(view.hasPart("u1"),true);
    assert.equal(view.focusPart("nope"),false);
    assert.equal(view.focusPart("Q4"),true);
    assert.deepEqual([state.cx,state.cy,state.flip,state.selectedPart?.ref],[60,40,true,"Q4"]);
    assert.match(root.querySelector("[data-status]").textContent,/Q4/);
    assert.ok(state.scale>20);
    assert.equal(view.focusPart("U1"),true);
    assert.equal(state.flip,false);
    const canvas=root.querySelector("canvas");
    canvas.fire("pointerdown",{pointerId:1,clientX:180,clientY:180});
    canvas.fire("pointerup",{pointerId:1,clientX:180,clientY:180});
    assert.equal(state.selectedPart?.ref,"U1");
    const region=root.querySelector('[data-confidence]=region');
    region.checked=false;
    region.onchange?.({target:region});
    assert.equal(state.shownConfidence.region,false);
    const parts=root.querySelector("[data-parts]");
    parts.checked=false;
    parts.onchange?.({target:parts});
    assert.equal(state.showParts,false);
    canvas.fire("pointerdown",{pointerId:1,clientX:180,clientY:180});
    canvas.fire("pointerup",{pointerId:1,clientX:180,clientY:180});
    assert.equal(state.selectedPart,undefined);
    flush();
    assert.ok(canvas.coordinates.flat().every(Number.isFinite));
    view.dispose();
  } finally {
    for(const key of globals){
      const descriptor=old.get(key);
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);
      else Reflect.deleteProperty(globalThis,key);
    }
  }
});
