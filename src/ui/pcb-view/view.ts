import { assertPcb, pcbForScreen, convertDistance, groupBom, partBodyCorners, partConfidence, pcbBounds, PCB_CONFIDENCE, type PcbConfidence, type PcbDocument, type PcbLayer, type PcbPart, type PcbPoint } from "../../core/pcb.ts";
import { CONFIDENCE_COLORS } from "../part-shapes3d.ts";
import { CONFIDENCE_LABELS } from "./translations.ts";
import { $, esc } from "../dom.ts";
import { adaptedScale, cameraState, navigationKey, type FramedCamera } from "../camera.ts";
import { t } from "../i18n.ts";
import { highlightedNet, hitPrimitive, pcbPrimitives, SpatialIndex, type Primitive } from "./geometry.ts";
import { PCB_SCOPE } from "./translations.ts";
export class PcbView {
  private outlineLayers=new Set<string>();
  private paintOrder=new WeakMap<Primitive,number>();
  private pathCache=new WeakMap<Primitive,{
    lod:number;
    path:Path2D
  }>();
  private metadataPads=new Set<string>();
  private canvas:HTMLCanvasElement;
  private ctx:CanvasRenderingContext2D;
  private index:SpatialIndex;
  private primitives:Primitive[];
  private visible=new Map<string,boolean>();
  private colors=new Map<string,string>();
  private opacity=new Map<string,number>();
  private scale=1;
  private automatic=true;
  private savedCamera?: FramedCamera;

  private cx=0;
  private cy=0;
  private flip=false;
  private measure=false;
  private keyboardCursor=false;
  private measurePoints:PcbPoint[]=[];
  private unit:"mm"|"mil"|"inch"="mm";
  private highlighted=new Set<string>();
  private selected?:string;
  private groups:Record<string,string>={};
  private showParts=true;
  private readonly shownConfidence:Record<PcbConfidence,boolean>={measured:true,region:true,decorative:true};
  private selectedPart?:PcbPart;
  private pendingFocus?:PcbPart;
  private readonly bodies:{part:PcbPart;polygons:PcbPoint[][];circle:boolean;bounds:[number,number,number,number]}[]=[];
  private worker?:Worker;
  private resize:ResizeObserver;
  private frame=0;
  private disposed=false;
  private pointers=new Map<number,{
    x:number;
    y:number
  }>();
  private start?:{
    x:number;
    y:number;
    cx:number;
    cy:number
  };
  private moved=false;
  private layerCanvas=document.createElement("canvas");
  private eventAbort=new AbortController();
  readonly root:HTMLElement;
  readonly doc:PcbDocument;
  constructor(root:HTMLElement,doc:PcbDocument){
    doc=pcbForScreen(assertPcb(doc));
    this.root=root;
    this.doc=doc;
    this.outlineLayers=new Set(doc.layers.filter(l=>l.kind==="outline").map(l=>l.id));
    root.classList.add("pcb-view");
    root.innerHTML=`<div class="pcb-header"><div class="pcb-controls"><button class="sb-btn" data-fit>${t("Fit board")}</button><button class="sb-btn" data-flip aria-pressed="false">${t("Flip board")}</button><button class="sb-btn" data-measure aria-pressed="false">${t("Measure")}</button><select class="sb-select" data-unit aria-label="${t("Distance unit")}"><option>mm</option><option>mil</option><option>inch</option></select><label><input type="checkbox" data-silk checked> ${t("Silkscreen")}</label><label><input type="checkbox" data-mask> ${t("Mask")}</label><input class="sb-input" data-search placeholder="${t("Search parts")}" aria-label="${t("Search parts")}"></div>${doc.parts.length?`<div class="pcb-legend" aria-label="${t("Part confidence")}"><label><input type="checkbox" data-parts checked> ${t("Parts")}</label>${PCB_CONFIDENCE.map(c=>[c,doc.parts.filter(p=>partConfidence(p)===c).length] as const).filter(([,n])=>n).map(([c,n])=>`<label><input type="checkbox" data-confidence="${c}" checked><span class="sb-swatch" style="background:${CONFIDENCE_COLORS[c]}"></span>${esc(t(CONFIDENCE_LABELS[c]))} · ${n}</label>`).join("")}</div>`:""}<details class="pcb-help"><summary>${t("PCB navigation")}</summary><p class="sb-note">${t(PCB_SCOPE)}</p><p class="sb-note">${t("Pan with drag; pinch or scroll to zoom. Click copper to trace a net.")} ${t("Arrow keys move the keyboard cursor; Enter selects copper or a measurement point. Search lists parts and copper by name or net.")}</p><p class="sb-note">${t("Geometric connectivity is inferred from visible copper geometry, without zone fill computation.")}</p></details></div><div class="pcb-stage"><canvas tabindex="0" role="img" aria-label="${t("PCB canvas")}"></canvas></div><output data-status aria-live="polite">${t("Select copper to highlight a net.")}</output><div class="pcb-details"><div data-search-results class="pcb-results"></div><details><summary>${t("Layer stack")} · ${doc.layers.length} · ${doc.thickness} mm</summary><div class="pcb-stack" aria-label="${t("PCB layers")}">${[...doc.layers].sort((a,b)=>a.order-b.order).map(l=>`<label><input type="checkbox" data-layer="${esc(l.id)}"${l.kind==="mask"||l.kind==="paste"?"":" checked"}> <span>${esc(l.name)} · ${esc(t(l.kind))}${l.side?` · ${esc(t(l.side))}`:""}</span><input type="color" aria-label="${t("Colour")} ${esc(l.name)}" data-color="${esc(l.id)}" value="${l.color}"><input type="range" aria-label="${t("Opacity")} ${esc(l.name)}" data-opacity="${esc(l.id)}" min="0" max="1" step="0.05" value="0.8"></label>`).join("")}</div></details><details><summary>${t("BOM")} · ${doc.parts.filter(p=>p.confidence!=="decorative").length}</summary><div class="pcb-table"><table class="sb-table"><thead><tr>${["Ref.","Value","Footprint","Side","Quantity"].map(s=>`<th>${t(s)}</th>`).join("")}</tr></thead><tbody>${groupBom(doc).map(r=>`<tr><td>${esc(r.refs.join(", "))}</td><td>${esc(r.value)}</td><td>${esc(r.footprint)}</td><td>${esc(t(r.side))}</td><td>${r.quantity}</td></tr>`).join("")}</tbody></table></div></details></div>`;
    this.canvas=$(root,"canvas");
    this.ctx=this.canvas.getContext("2d")!;
    this.metadataPads=new Set(doc.pads.filter(p=>p.sourcePath).map(p=>p.id));
    this.primitives=pcbPrimitives(doc);
    this.primitives.forEach((p,i)=>this.paintOrder.set(p,i));
    this.index=new SpatialIndex([...this.primitives]);
    for(const l of doc.layers){
      this.visible.set(l.id,l.kind!=="mask"&&l.kind!=="paste");
      this.colors.set(l.id,l.color);
      this.opacity.set(l.id,0.8);
    }
    this.visible.set("Drill",true);
    for(const part of doc.parts){
      const blocks=part.body?[part.body,...part.body.stack??[]]:[{size:[1,1] as PcbPoint}],polygons=blocks.map(b=>partBodyCorners(part,b)),all=polygons.flat();
      this.bodies.push({part,polygons,circle:part.body?.shape==="cylinder",bounds:[Math.min(...all.map(p=>p[0])),Math.min(...all.map(p=>p[1])),Math.max(...all.map(p=>p[0])),Math.max(...all.map(p=>p[1]))]});
    }
    const parts=root.querySelector<HTMLInputElement>("[data-parts]");
    if(parts)parts.onchange=()=>{this.showParts=parts.checked;this.draw();};
    for(const el of root.querySelectorAll<HTMLInputElement>("[data-confidence]"))el.onchange=()=>{this.shownConfidence[el.dataset.confidence as PcbConfidence]=el.checked;this.draw();};
    $(root,"[data-fit]").onclick=()=>this.fit();
    $(root,"[data-flip]").onclick=(e)=>{
      this.flip=!this.flip;
      (e.currentTarget as HTMLElement).setAttribute("aria-pressed",String(this.flip));
      this.draw();
    };
    $(root,"[data-measure]").onclick=(e)=>{
      this.measure=!this.measure;
      this.measurePoints=[];
      (e.currentTarget as HTMLElement).setAttribute("aria-pressed",String(this.measure));
      this.status(t(this.measure?"Select two points to measure.":"Select copper to highlight a net."));
      this.draw();
    };
    $<HTMLSelectElement>(root,"[data-unit]").onchange=e=>{
      this.unit=(e.target as HTMLSelectElement).value as typeof this.unit;
      this.measureStatus();
    };
    for(const el of root.querySelectorAll<HTMLInputElement>("[data-layer]"))el.onchange=()=>{
      this.visible.set(el.dataset.layer!,el.checked);
      this.draw();
    };
    for(const el of root.querySelectorAll<HTMLInputElement>("[data-color]"))el.oninput=()=>{
      this.colors.set(el.dataset.color!,el.value);
      this.draw();
    };
    for(const el of root.querySelectorAll<HTMLInputElement>("[data-opacity]"))el.oninput=()=>{
      this.opacity.set(el.dataset.opacity!,+el.value);
      this.draw();
    };
    const toggle=(key:string,kind:string)=>{
      $<HTMLInputElement>(root,`[data-${key}]`).onchange=e=>{
        const on=(e.target as HTMLInputElement).checked;
        for(const l of doc.layers.filter(l=>l.kind===kind)){
          this.visible.set(l.id,on);
          const input=[...root.querySelectorAll<HTMLInputElement>("[data-layer]")].find(el=>el.dataset.layer===l.id);
          if(input)input.checked=on;
        }
        this.draw();
      };
    };
    toggle("silk","silk");
    toggle("mask","mask");
    const search=$<HTMLInputElement>(root,"[data-search]");
    const searchResults=()=>{
      const q=search.value.toLowerCase().trim(),results=$(root,"[data-search-results]");
      results.replaceChildren();
      results.hidden = !q;
      if (!q) return;
      const parts=doc.parts.filter(p=>p.ref&&`${p.ref} ${p.value} ${p.footprint}`.toLowerCase().includes(q)).slice(0,50);
      for(const p of parts){
        const b=document.createElement("button");
        b.className="sb-btn";
        b.textContent=`${p.ref} ${p.value}`;
        b.onclick=()=>{
          if (this.measure) { this.select(p.position); return; }
          this.automatic=false;
          [this.cx,this.cy]=p.position;
          this.scale=Math.max(this.scale,20);
          this.markPart(p);
          this.draw();
        };
        results.append(b);
      }
      const copperLayers = new Set(this.doc.layers.filter(l => l.kind === "copper").map(l => l.id));
      const copper = this.primitives.filter(p => !p.clear && copperLayers.has(p.layer) && `${p.id} ${p.net ?? ""}`.toLowerCase().includes(q)).slice(0, 50);
      for (const primitive of copper) {
        const button = document.createElement("button");
        button.className = "sb-btn";
        button.textContent = `${primitive.id} ${primitive.net ?? t("Connected copper")}`;
        button.onclick = () => { if (this.measure) this.select([(primitive.bounds[0] + primitive.bounds[2]) / 2, (primitive.bounds[1] + primitive.bounds[3]) / 2]); else this.selectCopper(primitive); };
        results.append(button);
      }
      if(!parts.length && !copper.length)results.textContent=t("No parts found");
    };
    search.oninput=searchResults;
    searchResults();
    this.bindCanvas();
    this.resize=new ResizeObserver(()=>{
      if(this.canvas.clientWidth&&this.canvas.clientHeight){
        if (this.pendingFocus) {
          const part=this.pendingFocus;
          this.pendingFocus=undefined;
          this.centre(part);
        } else if (this.savedCamera) {
          const frame = { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
          this.scale = Math.max(.001, Math.min(5000, adaptedScale(this.savedCamera, frame)));
          this.savedCamera = undefined;
          this.draw();
        } else if(this.automatic)this.fit();
        else this.draw();
      }
    });
    this.resize.observe(this.canvas);
    this.fit();
    if(this.primitives.some(p=>doc.layers.find(l=>l.id===p.layer)?.kind==="copper"&&!p.net&&!p.clear)){
      void this.computeConnectivity(doc);
    }
  }
  private async computeConnectivity(doc:PcbDocument){
    this.status(t("Computing copper connectivity..."));
    try {
      if(typeof Worker==="undefined")throw Error("Worker unavailable");
      const {
        default:ConnectivityWorker
      }
      =await import("./connectivity.worker.ts?worker&inline");
      if(this.disposed)return;
      this.worker=new ConnectivityWorker();
      this.worker.onmessage=event=>{
        if(event.data.groups){
          this.groups=event.data.groups;
          if(this.selected)this.highlighted=highlightedNet(this.doc,this.selected,this.groups);
          this.status(t("Select copper to highlight a net."));
          this.draw();
        }
        else this.status(t(event.data.error??"Model limit: Copper connectivity could not be computed."));
        this.worker?.terminate();
        this.worker=undefined;
      };
      this.worker.onerror=()=>{
        this.status(t("Model limit: Copper connectivity could not be computed."));
        this.worker?.terminate();
        this.worker=undefined;
      };
      this.worker.postMessage(doc);
    } catch {
      if(!this.disposed)this.status(t("Model limit: Copper connectivity could not be computed."));
    }
  }
  private status(message:string){
    $(this.root,"[data-status]").textContent=message;
  }
  private fit(){
    this.automatic=true;
    if(!this.canvas.clientWidth||!this.canvas.clientHeight){
      return;
    }
    const [x,y,w,h]=pcbBounds(this.doc);
    this.cx=x+w/2;
    this.cy=y+h/2;
    this.scale=Math.max(0.001,Math.min((this.canvas.clientWidth||400)/w,(this.canvas.clientHeight||360)/h)*0.9);
    this.draw();
  }
  private world(x:number,y:number):PcbPoint{
    return [this.cx+(x-this.canvas.clientWidth/2)/this.scale*(this.flip?-1:1),this.cy+(y-this.canvas.clientHeight/2)/this.scale];
  }
  private local(e:PointerEvent|WheelEvent){
    const r=this.canvas.getBoundingClientRect();
    return {
      x:e.clientX-r.left,y:e.clientY-r.top
    };
  }
  private zoom(factor:number,x:number,y:number){
    this.automatic=false;
    const before=this.world(x,y);
    this.scale=Math.max(0.001,Math.min(5000,this.scale*factor));
    const after=this.world(x,y);
    this.cx+=before[0]-after[0];
    this.cy+=before[1]-after[1];
    this.draw();
  }
  private bindCanvas(){
    const signal=this.eventAbort.signal;
    this.canvas.addEventListener("wheel",e=>{
      e.preventDefault();
      const p=this.local(e);
      this.zoom(Math.exp(-e.deltaY*0.001),p.x,p.y);
    },{
      passive:false,signal
    });
    this.canvas.addEventListener("pointerdown",e=>{
      const p=this.local(e);
      this.canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId,p);
      this.start={
        ...p,cx:this.cx,cy:this.cy
      };
      this.moved=this.pointers.size>1;
    },{
      signal
    });
    this.canvas.addEventListener("pointermove",e=>{
      if(!this.pointers.has(e.pointerId))return;
      const p=this.local(e),old=this.pointers.get(e.pointerId)!;
      if(this.pointers.size===2){
        const other=[...this.pointers.entries()].find(([id])=>id!==e.pointerId)![1],before=Math.hypot(old.x-other.x,old.y-other.y),after=Math.hypot(p.x-other.x,p.y-other.y);
        if(before>0){
          this.zoom(after/before,(old.x+other.x)/2,(old.y+other.y)/2);
          this.cx-=(p.x-old.x)/2/this.scale*(this.flip?-1:1);
          this.cy-=(p.y-old.y)/2/this.scale;
          this.draw();
        }
        this.moved=true;
        this.start=undefined;
      }else if(this.start){
        const dx=p.x-this.start.x,dy=p.y-this.start.y;
        if(Math.hypot(dx,dy)>4)this.moved=true;
        if(!this.moved)return;
        this.automatic=false;
        this.cx=this.start.cx-dx/this.scale*(this.flip?-1:1);
        this.cy=this.start.cy-dy/this.scale;
        this.draw();
      }
      this.pointers.set(e.pointerId,p);
    },{
      signal
    });
    const end=(e:PointerEvent)=>{
      const p=this.local(e);
      this.pointers.delete(e.pointerId);
      if(!this.moved&&this.start&&e.type!=="pointercancel")this.select(this.world(p.x,p.y));
      this.start=undefined;
    };
    this.canvas.addEventListener("pointerup",end,{
      signal
    });
    this.canvas.addEventListener("pointercancel",end,{
      signal
    });
    this.canvas.addEventListener("keydown",e=>{
      const key = navigationKey(e);
      if (!key || !["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","+","-","0","Enter"].includes(key)) return;
      e.preventDefault();
      e.stopPropagation();
      this.keyboardCursor=true;
      const step=40/this.scale;
      const horizontal=step*(this.flip?-1:1);
      if(key.startsWith("Arrow"))this.automatic=false;
      if(key==="ArrowLeft")this.cx-=horizontal;
      if(key==="ArrowRight")this.cx+=horizontal;
      if(key==="ArrowUp")this.cy-=step;
      if(key==="ArrowDown")this.cy+=step;
      if(key==="+")this.zoom(1.25,this.canvas.clientWidth/2,this.canvas.clientHeight/2);
      if(key==="-")this.zoom(0.8,this.canvas.clientWidth/2,this.canvas.clientHeight/2);
      if(key==="0")this.fit();
      if(key==="Enter")this.select([this.cx,this.cy]);
      else this.status(`${t("Keyboard cursor")}: ${this.cx.toFixed(3)}, ${this.cy.toFixed(3)} mm`);
      this.draw();
    },{
      signal
    });
  }
  private select(point:PcbPoint){
    if(this.measure){
      if(this.measurePoints.length===2)this.measurePoints=[];
      this.measurePoints.push(point);
      this.measureStatus();
      this.draw();
      return;
    }
    const r=5/this.scale;
    const candidates=this.index.query([point[0]-r,point[1]-r,point[0]+r,point[1]+r]);
    const copper=this.paintLayers().filter(l=>l.kind==="copper"&&this.visible.get(l.id)&&(this.opacity.get(l.id)??1)>0).reverse();
    const layers = new Map(copper.map(layer => [layer.id, { clear: -1, exact: -1, near: -1, hit: undefined as Primitive | undefined, fallback: undefined as Primitive | undefined }]));
    for (const p of candidates) {
      if (p.kind === "drill") {
        if (this.visible.get(p.layer) && hitPrimitive(p, point)) { this.selectCopper(); return; }
        continue;
      }
      const layer = layers.get(p.layer);
      if (!layer || p.nonImaging || this.metadataPads.has(p.id)) continue;
      const order = this.paintOrder.get(p)!;
      if (p.clear) {
        if (order > layer.clear && hitPrimitive(p, point)) layer.clear = order;
      } else if (order > layer.exact && hitPrimitive(p, point)) {
        layer.exact = order;
        layer.hit = p;
      } else if (order > layer.near && hitPrimitive(p, point, r)) {
        layer.near = order;
        layer.fallback = p;
      }
    }
    for (const layer of layers.values()) if (layer.exact > layer.clear) { this.selectCopper(layer.hit); return; }
    for (const layer of layers.values()) if (layer.near > layer.clear) { this.selectCopper(layer.fallback); return; }
    const body=this.bodies.filter(b=>this.partShown(b.part)&&b.polygons.some(poly=>inside(poly,point))).sort((a,b)=>(a.bounds[2]-a.bounds[0])*(a.bounds[3]-a.bounds[1])-(b.bounds[2]-b.bounds[0])*(b.bounds[3]-b.bounds[1]))[0];
    if(body){this.markPart(body.part);this.draw();return;}
    this.selectCopper();
  }
  private partShown(p:PcbPart){
    return this.showParts&&this.shownConfidence[partConfidence(p)];
  }
  private markPart(p:PcbPart){
    this.selected=undefined;
    this.selectedPart=p;
    this.highlighted=new Set(p.pins.flatMap(id=>[id,this.doc.pads.find(q=>q.id===id)?.sourcePath??id]));
    this.status([p.ref,p.value,t(CONFIDENCE_LABELS[partConfidence(p)]),p.body?`${p.body.size[0].toFixed(2)} × ${p.body.size[1].toFixed(2)} × ${p.body.height.toFixed(2)} mm`:""].filter(Boolean).join(" · "));
  }
  hasPart(ref:string){
    return !!this.findPart(ref);
  }
  private findPart(ref:string){
    const key=ref.trim().toLowerCase();
    return key?this.doc.parts.find(p=>p.ref.toLowerCase()===key):undefined;
  }
  /** Centres the view on a part, turning the board to the side it is on. */
  focusPart(ref:string){
    const part=this.findPart(ref);
    if(!part)return false;
    if(this.measure)$(this.root,"[data-measure]").click();
    const level=partConfidence(part),partsBox=this.root.querySelector<HTMLInputElement>("[data-parts]"),levelBox=this.root.querySelector<HTMLInputElement>(`[data-confidence="${level}"]`);
    this.showParts=this.shownConfidence[level]=true;
    if(partsBox)partsBox.checked=true;
    if(levelBox)levelBox.checked=true;
    if(this.flip!==(part.side==="bottom")){
      this.flip=part.side==="bottom";
      $(this.root,"[data-flip]").setAttribute("aria-pressed",String(this.flip));
    }
    this.markPart(part);
    this.savedCamera=undefined;
    if(!this.canvas.clientWidth||!this.canvas.clientHeight){this.automatic=false;this.pendingFocus=part;[this.cx,this.cy]=part.position;return true;}
    this.centre(part);
    return true;
  }
  private centre(part:PcbPart){
    const body=this.bodies.find(b=>b.part===part),[x0,y0,x1,y1]=body?.bounds??[part.position[0]-1,part.position[1]-1,part.position[0]+1,part.position[1]+1];
    this.automatic=false;
    this.cx=(x0+x1)/2;
    this.cy=(y0+y1)/2;
    this.scale=Math.max(0.001,Math.min(5000,Math.min(this.canvas.clientWidth/Math.max(2,(x1-x0)*4),this.canvas.clientHeight/Math.max(2,(y1-y0)*4))));
    this.draw();
  }
  private selectCopper(hit?: Primitive) {
    this.selected = hit?.id;
    this.selectedPart = undefined;
    this.highlighted = hit ? highlightedNet(this.doc, hit.id, this.groups) : new Set();
    this.status(hit?.net ?? t(hit ? "Connected copper" : "Select copper to highlight a net."));
    this.draw();
  }
  private measureStatus(){
    if(this.measurePoints.length===2){
      const [a,b]=this.measurePoints;
      this.status(`${convertDistance(Math.hypot(a[0]-b[0],a[1]-b[1]),this.unit).toFixed(4)} ${this.unit}`);
    }
  }
  private draw(){
    if(!this.frame&&!this.disposed)this.frame=requestAnimationFrame(()=>{
      this.frame=0;
      this.render();
    });
  }
  private paintLayers(): PcbLayer[] {
    const rank = { copper: 0, mask: 1, paste: 2, silk: 3, other: 4, outline: 5, drill: 6 };
    return [...this.doc.layers].sort((a,b)=>rank[a.kind]-rank[b.kind] || (a.kind==="copper"&&!this.flip?b.order-a.order:a.order-b.order));
  }

  navState() {
    return { flip: this.flip, camera: this.savedCamera ?? (this.automatic ? null : { x: this.cx, y: this.cy, k: this.scale, frame: { width: this.canvas.clientWidth, height: this.canvas.clientHeight } }),
      layers: [...this.visible].map(([id, visible]) => ({ id, visible, color: this.colors.get(id), opacity: this.opacity.get(id) })) };
  }

  restoreNav(value: unknown) {
    if (!value || typeof value !== "object") return;
    const state = value as ReturnType<PcbView["navState"]>;
    if (typeof state.flip === "boolean") {
      this.flip = state.flip;
      $(this.root,"[data-flip]").setAttribute("aria-pressed", String(this.flip));
    }
    if (cameraState(state.camera)) {
      this.automatic = false;
      ({ x: this.cx, y: this.cy, k: this.scale } = state.camera);
      this.savedCamera = state.camera;
    }
    if (Array.isArray(state.layers)) for (const layer of state.layers) {
      if (!layer || !this.visible.has(layer.id)) continue;
      if (typeof layer.visible === "boolean") this.visible.set(layer.id, layer.visible);
      if (typeof layer.color === "string" && /^#[0-9a-f]{6}$/i.test(layer.color)) this.colors.set(layer.id, layer.color);
      if (typeof layer.opacity === "number" && layer.opacity >= 0 && layer.opacity <= 1) this.opacity.set(layer.id, layer.opacity);
    }
    for (const input of this.root.querySelectorAll<HTMLInputElement>("[data-layer], [data-color], [data-opacity]")) {
      if (input.dataset.layer) input.checked = this.visible.get(input.dataset.layer) ?? false;
      if (input.dataset.color) input.value = this.colors.get(input.dataset.color) ?? input.value;
      if (input.dataset.opacity) input.value = String(this.opacity.get(input.dataset.opacity) ?? input.value);
    }
    for (const [selector, kind] of [["[data-silk]", "silk"], ["[data-mask]", "mask"]]) {
      const input = $<HTMLInputElement>(this.root, selector);
      const layers = this.doc.layers.filter(layer => layer.kind === kind);
      const count = layers.filter(layer => this.visible.get(layer.id)).length;
      input.checked = count > 0 && count === layers.length;
      input.indeterminate = count > 0 && count < layers.length;
    }
    this.draw();
  }

  pngCanvas() {
    this.render();
    return this.canvas;
  }

  private render(){
    const w=this.canvas.clientWidth,h=this.canvas.clientHeight;
    if(!w||!h)return;
    const ratio=Math.min(devicePixelRatio||1,2),pw=Math.ceil(w*ratio),ph=Math.ceil(h*ratio);
    if(this.canvas.width!==pw||this.canvas.height!==ph){
      this.canvas.width=pw;
      this.canvas.height=ph;
      this.layerCanvas.width=pw;
      this.layerCanvas.height=ph;
    }
    const ctx=this.ctx;
    ctx.setTransform(1,0,0,1,0,0);
    ctx.fillStyle="#101c22";
    ctx.fillRect(0,0,pw,ph);
    const a=this.world(0,0),b=this.world(w,h),visible=this.index.query([Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])]).sort((a,b)=>this.paintOrder.get(a)!-this.paintOrder.get(b)!);
    const transform=(c:CanvasRenderingContext2D)=>c.setTransform(this.scale*ratio*(this.flip?-1:1),0,0,this.scale*ratio,(w/2-this.cx*this.scale*(this.flip?-1:1))*ratio,(h/2-this.cy*this.scale)*ratio);
    const paint=(c:CanvasRenderingContext2D,p:Primitive)=>{
      if(p.nonImaging&&!this.outlineLayers.has(p.layer))return;
      const projected=Math.max(p.bounds[2]-p.bounds[0],p.bounds[3]-p.bounds[1])*this.scale;
      if(projected<0.25)return;
      if(p.filled&&projected<3){
        c.fillRect(p.bounds[0],p.bounds[1],p.bounds[2]-p.bounds[0],p.bounds[3]-p.bounds[1]);
        return;
      }
      const lod=Math.floor(Math.log2(this.scale)),cached=this.pathCache.get(p);
      let path=cached?.lod===lod?cached.path:undefined;
      if(!path){
        path=new Path2D();
        let last:PcbPoint|undefined;
        const tolerance=0.6/(2**lod);
        for(let i=0;i<p.points.length;i++){
          const pt=p.points[i];
          if(i>0&&i<p.points.length-1&&last&&Math.hypot(pt[0]-last[0],pt[1]-last[1])<tolerance)continue;
          if(!last)path.moveTo(...pt);
          else path.lineTo(...pt);
          last=pt;
        }
        if(p.filled){
          path.closePath();
          for(const hole of p.holes??[]){
            hole.forEach((p,i)=>i?path!.lineTo(...p):path!.moveTo(...p));
            path.closePath();
          }
        }
        if(p.points.length===1)path.arc(...p.points[0],p.width/2,0,Math.PI*2);
        this.pathCache.set(p,{
          lod,path
        });
      }
      if(p.filled||p.points.length===1)c.fill(path,"evenodd");
      else{
        c.lineWidth=Math.max(p.width,0.6/this.scale);
        c.lineCap="round";
        c.lineJoin="round";
        c.stroke(path);
      }
    };
    transform(ctx);
    ctx.fillStyle="#214331";
    ctx.beginPath();
    for(const outline of this.doc.outline){
      outline.forEach((p,i)=>i?ctx.lineTo(...p):ctx.moveTo(...p));
      ctx.closePath();
    }
    ctx.fill("evenodd");
    const lc=this.layerCanvas.getContext("2d")!;
    for(const l of this.paintLayers()){
      if(!this.visible.get(l.id))continue;
      lc.setTransform(1,0,0,1,0,0);
      lc.clearRect(0,0,pw,ph);
      transform(lc);
      lc.fillStyle=lc.strokeStyle=this.colors.get(l.id)!;
      const paths=visible.filter(p=>p.layer===l.id&&p.kind!=="drill"&&!this.metadataPads.has(p.id));
      for(const p of paths){
        lc.globalCompositeOperation=p.clear?"destination-out":"source-over";
        paint(lc,p);
      }
      lc.globalCompositeOperation="source-over";
      for(const text of l.texts){
        if(text.hidden||text.size*this.scale<5)continue;
        lc.save();
        lc.translate(...text.at);
        lc.rotate(text.rotation*Math.PI/180);
        lc.font=`${text.size}px sans-serif`;
        lc.textAlign=text.anchor==="start"?"left":text.anchor==="end"?"right":"center";
        lc.fillText(text.text,0,0);
        lc.restore();
      }
      ctx.setTransform(1,0,0,1,0,0);
      ctx.globalAlpha=this.opacity.get(l.id)??1;
      ctx.drawImage(this.layerCanvas,0,0);
      ctx.globalAlpha=1;
    }
    for(const layer of this.doc.layers.filter(l=>this.visible.get(l.id))){
      const paths=visible.filter(p=>p.layer===layer.id&&!this.metadataPads.has(p.id));
      if(!paths.some(p=>(this.highlighted.has(p.id)||this.highlighted.has(p.sourceId??p.id))))continue;
      lc.setTransform(1,0,0,1,0,0);
      lc.clearRect(0,0,pw,ph);
      transform(lc);
      lc.strokeStyle=lc.fillStyle="#ffe56b";
      for(const p of paths){
        if(!p.clear&&!(this.highlighted.has(p.id)||this.highlighted.has(p.sourceId??p.id)))continue;
        lc.globalCompositeOperation=p.clear?"destination-out":"source-over";
        paint(lc,p);
      }
      lc.globalCompositeOperation="source-over";
      ctx.setTransform(1,0,0,1,0,0);
      ctx.globalAlpha=0.85;
      ctx.drawImage(this.layerCanvas,0,0);
      ctx.globalAlpha=1;
    }
    transform(ctx);
    ctx.fillStyle=ctx.strokeStyle="#101c22";
    for(const p of visible)if(p.kind==="drill"&&this.visible.get(p.layer))paint(ctx,p);
    if(this.showParts){
      const [qx0,qy0,qx1,qy1]=[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
      for(const body of this.bodies){
        const p=body.part,c=partConfidence(p);
        if(!this.shownConfidence[c]||body.bounds[2]<qx0||body.bounds[0]>qx1||body.bounds[3]<qy0||body.bounds[1]>qy1)continue;
        const near=(p.side==="bottom")===this.flip,selected=this.selectedPart===p;
        ctx.globalAlpha=near?1:0.35;
        ctx.strokeStyle=CONFIDENCE_COLORS[c];
        ctx.fillStyle=CONFIDENCE_COLORS[c]+"22";
        ctx.lineWidth=(selected?3:1.2)/this.scale;
        ctx.setLineDash(c==="region"?[5/this.scale,3/this.scale]:c==="decorative"?[1.5/this.scale,2.5/this.scale]:[]);
        for(const poly of body.polygons){
          ctx.beginPath();
          if(body.circle&&poly===body.polygons[0]){const [[ax,ay],,[bx,by]]=poly;ctx.arc((ax+bx)/2,(ay+by)/2,Math.min(Math.hypot(poly[1][0]-ax,poly[1][1]-ay),Math.hypot(poly[3][0]-ax,poly[3][1]-ay))/2,0,Math.PI*2);}
          else{poly.forEach((q,i)=>i?ctx.lineTo(...q):ctx.moveTo(...q));ctx.closePath();}
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      ctx.globalAlpha=1;
    }
    if (this.keyboardCursor) {
      ctx.strokeStyle="#ffffff";
      ctx.lineWidth=1/this.scale;
      ctx.beginPath();
      ctx.moveTo(this.cx-6/this.scale,this.cy); ctx.lineTo(this.cx+6/this.scale,this.cy);
      ctx.moveTo(this.cx,this.cy-6/this.scale); ctx.lineTo(this.cx,this.cy+6/this.scale);
      ctx.stroke();
    }
    ctx.strokeStyle=ctx.fillStyle="#6fe7ff";
    ctx.lineWidth=2/this.scale;
    if(this.measurePoints.length){
      ctx.beginPath();
      this.measurePoints.forEach((p,i)=>i?ctx.lineTo(...p):ctx.moveTo(...p));
      ctx.stroke();
      for(const p of this.measurePoints){
        ctx.beginPath();
        ctx.arc(...p,4/this.scale,0,2*Math.PI);
        ctx.fill();
      }
    }
  }
  dispose(){
    this.disposed=true;
    this.eventAbort.abort();
    this.worker?.terminate();
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
  }
}

function inside(poly:PcbPoint[],[x,y]:PcbPoint){
  let hit=false;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++){
    const [xi,yi]=poly[i],[xj,yj]=poly[j];
    if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)hit=!hit;
  }
  return hit;
}
