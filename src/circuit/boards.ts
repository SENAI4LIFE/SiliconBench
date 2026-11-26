import { PCB_METADATA } from "./pcb-metadata.ts";
import type { PartDef, PinDef } from "./catalog.ts";
import type { BoardPcb } from "./pcb/types.ts";
const nanoPcb = PCB_METADATA["arduino-nano"];
const megaPcb = PCB_METADATA["arduino-mega-2560"];
const icePcb = PCB_METADATA["icebreaker"];
const s3Pcb = PCB_METADATA["esp32-s3-devkitc-1"];

/** An on-board component drawn on a board, in the board's grid units (0.1 in). */
export interface BoardComponent {
  kind: "ic" | "module" | "crystal" | "oscillator" | "button" | "led" | "usb" | "jack" | "regulator" | "jumper" | "connector" | "inductor" | "passive";
  x: number; y: number; w: number; h: number;
  ref: string;
  name: string;
  detail: string;
  /** For a LED: the pin label that lights it, for example D13. */
  pin?: string;
  package?: string;
  source?: string;
  layoutSource?: string;
  approx?: boolean;
  activeLow?: boolean;
  /** PCB body rotation about its centre, and populated face. */
  rot?: number; side?: "top" | "bottom";
  /** Schematic/BOM value and package; unspecified packages are explicitly identified. */
  value?: string;
  /** Header bars are drawn by BoardStyle.headers; bare copper has no populated body. */
  headerIndex?: number; populated?: boolean;
  pads?: [number, number, number, number][];
  /** LED rail or active-low GPIO, and momentary button signal. */
  power?: string; control?: { signal: string; action: "boot" | "reset" };
  /** Published rating; output current refers to the regulator, not a USB host budget. */
  dc?: { rail: string; maxAmps?: number; supplyRange?: [number, number]; source: string };
}

export interface BoardSilk { x: number; y: number; text: string; size: number; rotate?: 0 | 90 | 270; anchor?: "start" | "middle" | "end" }

export interface BoardStyle {
  pcb?: BoardPcb;
  substrate?: import("../core/board-substrate.ts").BoardSubstrate;
  /** Board outline as a polygon in grid units; a plain rectangle when absent. */
  outline?: [number, number][];
  /** Mounting holes: x, y, radius in grid units. */
  holes?: [number, number, number][];
  silk?: BoardSilk[];
  finish?: "glossy" | "matte";
  color: string; chip?: [number, number, number, number, string]; usb?: [number, number, number, number]; led?: [number, number]; headers: [number, number, number, number][]; components?: BoardComponent[] }

export const legacyPcbPins = new WeakMap<PinDef[], PinDef[]>();
export function pcbPins(pins: PinDef[], pcb: BoardPcb): PinDef[] {
  const result = pins.map(p => {
    const pad = pcb.pads[pcb.pinPads[p.id]];
    if (!pad) throw new Error(`Missing PCB header pad for ${p.id}`);
    return { ...p, x: pad[0], y: pad[1] };
  });
  legacyPcbPins.set(result, pins);
  return result;
}

export function pcbSize(pcb: BoardPcb): { w: number; h: number } {
  const xs = pcb.outline.map(p => p[0]), ys = pcb.outline.map(p => p[1]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

type ComponentInfo = Pick<BoardComponent, "kind" | "name" | "detail"> & Partial<Omit<BoardComponent, "x" | "y" | "w" | "h" | "rot" | "side" | "pads" | "approx" | "layoutSource" | "source" | "headerIndex">>;
/** `fitted` lists the populated designators from the official BOM; other CAD footprints stay as bare copper (not fitted). */
export function pcbStyle(pcb: BoardPcb, color: string, info: Record<string, ComponentInfo> = {}, fitted?: ReadonlySet<string>): BoardStyle {
  const components = pcb.parts.map(p => {
      const pkg = p.package.toUpperCase();
      const kind: BoardComponent["kind"] = /USB/.test(pkg + p.value.toUpperCase()) ? "usb" : /POWERSUPPLY_DC/.test(pkg) ? "jack"
        : /LED|D_0603/.test(pkg) ? "led" : /^SW\d|^RESET$/.test(p.ref) ? "button"
        : /1117|2985/.test(p.value) ? "regulator" : /^U\d|^IC\d|^ZU\d/.test(p.ref) ? "ic"
        : /^Y\d/.test(p.ref) ? "crystal" : /HEADER|SOCKET|^1X|^2X|HEAD15/.test(pkg) ? "connector"
        : /JUMPER|^SJ$/.test(pkg) ? "jumper" : /^L\d/.test(p.ref) ? "inductor" : "passive";
      // Test points, fiducials and solder jumpers have copper, but no populated body.
      const unfitted = !!fitted && !fitted.has(p.ref), bare = unfitted || /FID|^FD-|^TP|^SJ$|(?:^|:)J_|PKL_PADS:/.test(pkg);
      const w = bare ? 0 : p.w, h = bare ? 0 : p.h;
      return { ...(unfitted ? { kind, name: "Not fitted", detail: "Footprint not fitted; absent from the official BOM.", populated: false } : info[p.ref] ?? { kind, name: p.value, detail: `${p.ref}: ${p.package}.` }),
        source: pcb.source.url, package: p.package, ref: p.ref, x: p.x - w / 2, y: p.y - h / 2, w, h, rot: p.rot, side: p.side };
    });
  return { pcb, color, finish: "matte", outline: pcb.outline, holes: pcb.holes, headers: [], components };
}

export type LabelBox = [number, number, number, number];
export interface BoardLabel {
  id: string; text: string; x: number; y: number; size: number; rotate: number; anchor?: "start" | "middle" | "end";
  box: LabelBox; kind: "pin" | "ref" | "silk" | "marking";
  leader?: [number, number]; owner?: string;
}
export interface LabelObstacle { box: LabelBox; kind: "body" | "pad" | "hole" | "via"; id?: string; side?: "top" | "bottom" }
export const MIN_BOARD_FONT = 0.28;
export function rotatedBox(x: number, y: number, w: number, h: number, angle = 0): LabelBox {
  const a = angle * Math.PI / 180, rw = Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h,
    rh = Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * h;
  return [x + (w - rw) / 2, y + (h - rh) / 2, rw, rh];
}
export function labelBox(text: string, size: number, x: number, y: number, rotate = 0): LabelBox {
  // Include ascenders, descenders and the silkscreen halo, not just the baseline.
  const w = 0.6 * size * [...text].length, top = -size, bottom = size * 0.25;
  return rotate === -90 ? [x + top, y - w / 2, bottom - top, w] : [x - w / 2, y + top, w, bottom - top];
}
const crosses = (a: LabelBox, b: LabelBox, gap = 0.1) => a[0] < b[0] + b[2] + gap && b[0] < a[0] + a[2] + gap
  && a[1] < b[1] + b[3] + gap && b[1] < a[1] + a[3] + gap;
const contains = (a: LabelBox, b: LabelBox, gap = 0) => b[0] >= a[0] + gap && b[1] >= a[1] + gap
  && b[0] + b[2] <= a[0] + a[2] - gap && b[1] + b[3] <= a[1] + a[3] - gap;

/** Visible copper on both faces is reserved, including passive pads and mounting rings. */
export function boardObstacles(def: PartDef): LabelObstacle[] {
  const st = def.style!, out: LabelObstacle[] = [];
  for (const c of st.components ?? []) for (const pad of c.pads ?? []) out.push({ box: pad, kind: "pad", id: c.ref, side: c.side });
  for (const c of st.components ?? []) if (c.w && c.h) {
    out.push({ box: rotatedBox(c.x, c.y, c.w, c.h, c.rot), kind: "body", id: c.ref });
    if (!st.pcb && c.kind === "ic" && Math.min(c.w, c.h) >= 1.2) {
      for (const box of [[c.x, c.y - 0.18, c.w, 0.18], [c.x, c.y + c.h, c.w, 0.18],
        [c.x - 0.18, c.y, 0.18, c.h], [c.x + c.w, c.y, 0.18, c.h]] as LabelBox[]) out.push({ box, kind: "pad" });
    }
    if (!st.pcb && c.kind === "regulator") out.push({ box: [c.x + c.w * 0.2, c.y - 0.15, c.w * 0.6, 0.15], kind: "pad" });
  }
  for (const [x, y, w, h] of st.headers) out.push({ box: [x, y, w, h], kind: "body" });
  if (st.usb) out.push({ box: st.usb, kind: "body" });
  if (st.chip) out.push({ box: st.chip.slice(0, 4) as LabelBox, kind: "body" });
  for (const [x, y, r] of st.holes ?? []) out.push({ box: [x - r - 0.12, y - r - 0.12, 2 * (r + 0.12), 2 * (r + 0.12)], kind: "hole" });
  if (st.pcb) {
    for (const [x, y, w, h, rot] of st.pcb.pads) out.push({ box: rotatedBox(x - w / 2, y - h / 2, w, h, rot), kind: "pad" });
    for (const [x, y, r] of st.pcb.vias) out.push({ box: [x - r, y - r, 2 * r, 2 * r], kind: "via" });
  } else for (const p of def.pins) out.push({ box: [p.x - 0.2, p.y - 0.2, 0.4, 0.4], kind: "hole" });
  return out;
}

/** Labels stay with their physical anchor; crowded package references remain in tooltips. */
export function boardLabels(def: PartDef): BoardLabel[] {
  const st = def.style!, obstacles = boardObstacles(def), placed: BoardLabel[] = [];
  const outline = st.outline ?? [[-.5, -.5], [def.w-.5, -.5], [def.w-.5, def.h-.5], [-.5, def.h-.5]];
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
  const board: LabelBox = [Math.min(...xs), Math.min(...ys), Math.max(...xs)-Math.min(...xs), Math.max(...ys)-Math.min(...ys)];
  const inOutline=(x:number,y:number)=> {
    let result=false;
    for(let i=0,j=outline.length-1;i<outline.length;j=i++) {
      const [ax,ay]=outline[j],[bx,by]=outline[i];
      if(Math.abs((x-ax)*(by-ay)-(y-ay)*(bx-ax))<1e-7 && x>=Math.min(ax,bx)-1e-7 && x<=Math.max(ax,bx)+1e-7 && y>=Math.min(ay,by)-1e-7 && y<=Math.max(ay,by)+1e-7) return true;
      if((ay>y)!==(by>y) && x<(bx-ax)*(y-ay)/(by-ay)+ax) result=!result;
    }
    return result;
  };
  const onBoard=(b:LabelBox)=>contains(board,b,.04) && [[b[0],b[1]],[b[0]+b[2],b[1]],[b[0],b[1]+b[3]],[b[0]+b[2],b[1]+b[3]]].every(([x,y])=>inOutline(x,y));
  const clear = (box: LabelBox, owner?: string) => {
    const own = obstacles.find(o => o.kind === "body" && o.id === owner);
    return !obstacles.some(o => {
      if (own && contains(own.box, box, .1) && (o === own || o.kind === "pad" && contains(own.box, o.box))) return false;
      return crosses(box, o.box, .055);
    }) && !placed.some(l => crosses(box, l.box, .055));
  };
  const add = (id: string, text: string, kind: BoardLabel["kind"], x: number, y: number, size: number, rotate: 0 | -90, outside = false, owner?: string) => {
    const box = labelBox(text, size, x, y, rotate);
    if ((!outside && !onBoard(box)) || !clear(box, owner)) return false;
    placed.push({ id, text, kind, x, y, size, rotate, box, owner }); return true;
  };
  const rows=new Map<string,{p:PinDef;text:string;vertical:boolean;direction:number}[]>();
  for (const p of def.pins) {
    const text=(p.label??p.id).replace(/ \u00b7 pin \d+$/,"").replace(/^P\d[AB]?\./,"");
    const printed=`${def.role==="fpga"?`${p.number} `:""}${text}`;
    const along=(axis:"x"|"y")=>def.pins.filter(q=>q!==p&&Math.abs(q[axis]-p[axis])<.03&&Math.hypot(q.x-p.x,q.y-p.y)<1.1).length;
    const vertical=along("x")>along("y"),axis=vertical?"x":"y",other=vertical?"y":"x";
    const parallel=def.pins.filter(q=>Math.abs(q[other]-p[other])<.03&&Math.abs(q[axis]-p[axis])>.03&&Math.abs(q[axis]-p[axis])<1.1);
    const direction=parallel.length?(p[axis]<parallel[0][axis]?-1:1):p[axis]<(vertical?board[0]+board[2]/2:board[1]+board[3]/2)?-1:1;
    const key=`${vertical}:${p[axis].toFixed(2)}:${direction}`,row=rows.get(key)??[];
    row.push({p,text:printed,vertical,direction});rows.set(key,row);
  }
  const pinLabel=({p,text,vertical}:{p:PinDef;text:string;vertical:boolean},direction:number,gap:number,size:number,shift=0):BoardLabel=>{
    const width=.6*size*[...text].length,rotate=vertical?0:-90;
    const x=p.x+(vertical?direction*(gap+width/2):size*.375+shift),y=p.y+(vertical?size*.375+shift:direction*(gap+width/2));
    return {id:p.id,text,kind:"pin",x,y,size,rotate,box:labelBox(text,size,x,y,rotate)};
  };
  const GAPS=[.7,.85,1,1.15,1.3,1.45,1.6],SIZES=[.36,.32,MIN_BOARD_FONT];
  // Labels may leave the outline only beside an edge header, and always stay within reach of their own pin.
  const near=(l:BoardLabel,p:PinDef)=>Math.hypot(Math.max(l.box[0]-p.x,0,p.x-l.box[0]-l.box[2]),Math.max(l.box[1]-p.y,0,p.y-l.box[1]-l.box[3]))<=1.75;
  const segDist=(x:number,y:number,o:number[][])=>Math.min(...o.map((a,i)=>{const b=o[(i+1)%o.length],dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(x-a[0]-t*dx,y-a[1]-t*dy);}));
  const edgePin=(p:PinDef)=>segDist(p.x,p.y,outline)<=1.8;
  const fits=(l:BoardLabel,p:PinDef)=>clear(l.box)&&near(l,p)&&(edgePin(p)||onBoard(l.box));
  for(const row of rows.values()) {
    // Preferred: one aligned row beside the header, outward first, then inward, shrinking to the minimum legible size.
    let result:BoardLabel[]|undefined;
    search: for(const size of SIZES) for(const flip of [1,-1]) for(const gap of GAPS) {
      const labels=row.map(r=>pinLabel(r,r.direction*flip,gap,size));
      if(labels.every((l,i)=>fits(l,row[i].p))){result=labels;break search;}
    }
    if(result){placed.push(...result);continue;}
    // A crowded header keeps every label beside its own pin; each one takes the nearest clear slot on either side.
    for(const r of row) {
      let best:BoardLabel|undefined;
      // Half-pitch shifts let a label sit between the holes of a neighbouring connector.
      const gaps = edgePin(r.p) ? GAPS : [...GAPS, .4];
      each: for(const shift of [0,-.5,.5]) for(const size of SIZES) for(const flip of [1,-1]) for(const gap of gaps) {
        const l=pinLabel(r,r.direction*flip,gap,size,shift);
        if(fits(l,r.p)){best=l;break each;}
      }
      placed.push(best??pinLabel(r,r.direction,GAPS[0],MIN_BOARD_FONT));
    }
  }
  const local = (id: string, text: string, kind: BoardLabel["kind"], x: number, y: number, max: number, owner?: string) => {
    for (const size of [...new Set([Math.max(MIN_BOARD_FONT, Math.min(max,.5)), .3, MIN_BOARD_FONT])]) {
      for (const [dx,dy] of [[0,0],[0,-.4],[0,.4],[-.4,0],[.4,0],[0,-.8],[0,.8]]) {
        const box=labelBox(text,size,x+dx,y+dy);
        const body=obstacles.find(o=>o.id===owner && o.kind==="body");
        if (kind==="marking" && body && !contains(body.box,box,.1)) continue;
        if (add(id,text,kind,x+dx,y+dy,size,0,false,owner)) return;
      }
    }
  };
  for (const c of st.components ?? []) {
    if (c.side === "bottom" || !c.w || !c.h) continue;
    const cx = c.x+c.w/2, cy = c.y+c.h/2;
    if(!st.pcb)local(`ref-${c.ref}`, c.ref, "ref", cx, cy+.1, .3, c.ref);
    if (!st.pcb && ["module","ic","crystal","oscillator","regulator"].includes(c.kind))
      local(`name-${c.ref}`,c.name,"marking",cx,cy-.45,.4,c.ref);
    // Large packages on CAD boards carry their part marking (e.g. the module name) on the body itself.
    else if (st.pcb && ["module","ic"].includes(c.kind) && Math.min(c.w,c.h) >= 1.5)
      local(`name-${c.ref}`,c.name,"marking",cx,cy+.15,.45,c.ref);
  }
  for(const [i,t] of (st.pcb?.texts??[]).entries()) {
    if(t.hidden||t.side==="bottom"||t.role==="value")continue;
    // Unresolved CAD placeholders (">NAME") and test-point designators are not printed on the boards.
    if(t.text.startsWith(">")||t.role==="reference"&&/^TP/i.test(t.part??""))continue;
    // Printed text keeps the manufacturer's position, size and footprint on the board. Text printed upside
    // down (as read from the board's top view) is turned 180 degrees in place: the anchor swaps ends and
    // the baseline moves across, so the text covers exactly the same area, now readable. Where the
    // assembled board would cover it (a body, pad or via on top) it is nudged at most a quarter pitch,
    // otherwise left to the component tooltip, exactly as it is hidden on the real board.
    const size=Math.max(t.size,MIN_BOARD_FONT), w=.6*size*[...t.text].length;
    const raw=((t.rotation%360)+360)%360, flipped=raw>90+1e-9&&raw<=270+1e-9;
    const rotation=flipped?raw-180:raw>270?raw-360:raw, a=rotation*Math.PI/180;
    const original=t.anchor??"middle", anchor:typeof original=flipped?(original==="start"?"end":original==="end"?"start":"middle"):original;
    const lift=flipped?.75*size:0, ox=-lift*Math.sin(a), oy=lift*Math.cos(a);
    const left=anchor==="start"?0:anchor==="end"?-w:-w/2;
    for(const [dx,dy] of [[0,0],[0,-.25],[0,.25],[-.25,0],[.25,0]]) {
      const x=t.at[0]+ox+dx,y=t.at[1]+oy+dy;
      // Exact bounds of the rendered text, rotated about its anchor point as SVG does.
      const corners=[[left,-size],[left+w,-size],[left,size*.25],[left+w,size*.25]].map(([u,v])=>[x+u*Math.cos(a)-v*Math.sin(a),y+u*Math.sin(a)+v*Math.cos(a)]);
      const xs=corners.map(c=>c[0]),ys=corners.map(c=>c[1]),box:LabelBox=[Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)];
      const owner=st.components?.find(c=>c.ref===t.part&&c.w&&c.h), body=owner&&[owner.x,owner.y,owner.w,owner.h];
      const gap=body?Math.max(body[0]-box[0]-box[2],box[0]-body[0]-body[2],0)+Math.max(body[1]-box[1]-box[3],box[1]-body[1]-body[3],0):0;
      if(!onBoard(box)||!clear(box,t.part)||gap>1.2)continue;
      placed.push({id:t.role==="reference"?`ref-${t.part}`:`cad-text-${i}`,text:t.text,kind:t.role==="reference"?"ref":"silk",x,y,size,rotate:rotation,anchor,owner:t.part,box});
      break;
    }
  }
  for (const [i,s] of (st.silk ?? []).entries()) local(`silk-${i}`,s.text,"silk",s.x,s.y,s.size);
  return placed;
}

// A polygonal approximation of rounded PCB corners, using the renderer's -0.5 origin.
const roundedOutline = (w: number, h: number, r = 0.35): [number, number][] => [
  [-0.5 + r, -0.5], [w - 0.5 - r, -0.5], [w - 0.5 - r * 0.3, -0.5 + r * 0.3],
  [w - 0.5, -0.5 + r], [w - 0.5, h - 0.5 - r], [w - 0.5 - r * 0.3, h - 0.5 - r * 0.3],
  [w - 0.5 - r, h - 0.5], [-0.5 + r, h - 0.5], [-0.5 + r * 0.3, h - 0.5 - r * 0.3],
  [-0.5, h - 0.5 - r], [-0.5, -0.5 + r], [-0.5 + r * 0.3, -0.5 + r * 0.3]
];
const rectangularOutline = (w: number, h: number): [number, number][] => [[-0.5, -0.5], [w - 0.5, -0.5], [w - 0.5, h - 0.5], [-0.5, h - 0.5]];

const powerOf = (n: string): 0 | 1 | undefined => (/^(GND|AGND|G)$/.test(n) ? 0 : /^(5V|3V3|3\.3|VIN|IOREF|VBUS|VSYS|3V3\(OUT\))$/.test(n) ? 1 : undefined);
const row = (names: string[], x0: number, y: number, ids?: (n: string, i: number) => string, step = 1): PinDef[] =>
  names.map((n, i) => ({ id: ids ? ids(n, i) : n, label: n, x: x0 + i * step, y, power: powerOf(n) }));
const gnds = (pins: PinDef[]) => pins.filter((p) => p.power === 0).map((p) => p.id);
const supplies = (pins: PinDef[], label: string) => pins.filter((p) => p.label === label).map((p) => p.id);

// Arduino Nano: pins 1-15 on one side, 16-30 on the other, numbered as in the Arduino Nano documentation.
const NANO_A = ["D1", "D0", "RESET", "GND", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "D10", "D11", "D12"];
const NANO_B = ["D13", "3V3", "AREF", "A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "5V", "RESET", "GND", "VIN"];
const nanoPins = [...row(NANO_A, 1, 1, (n, i) => `P${i + 1}`), ...row([...NANO_B].reverse(), 1, 7, (n, i) => `P${30 - i}`)];
export const arduinoNano: PartDef & { style: BoardStyle } = {
  type: "arduino-nano", name: "Arduino Nano", category: "boards", role: "avr", ...pcbSize(nanoPcb), pins: pcbPins(nanoPins, nanoPcb),
  groups: [gnds(nanoPins), supplies(nanoPins, "RESET")],
  style: pcbStyle(nanoPcb, "#1766a3", {
    "Y1": { kind: "crystal", name: "16 MHz", detail: "Provides the ATmega328P clock reference." },
    "PWR": { kind: "led", name: "Power LED", detail: "Indicates that the 5 V rail is powered." },
    "L": { kind: "led", name: "User LED", detail: "Indicates the D13 output state.", pin: "D13" },
    "TX": { kind: "led", name: "Transmit LED", detail: "Shows serial transmit activity controlled by the FT232RL." },
    "RX": { kind: "led", name: "Receive LED", detail: "Shows serial receive activity controlled by the FT232RL." }
  }),
  mcu: "ATmega328P, 16 MHz", run: "Runs compiled sketches (.hex) in avr8js.", licence: "CC BY-SA 4.0 (License.txt in Arduino's CAD files)",
  source: { label: "Arduino Nano documentation", url: "https://docs.arduino.cc/hardware/nano/" },
  docs: [{ label: "Official PCB design files", url: nanoPcb.source.url }, { label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000005-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/nano/" }],
  note: "Pin numbers follow the Arduino documentation. The D13 LED is on the board. PCB geometry and header locations follow the official CAD layout."
};

const MEGA_TOP = ["SCL", "SDA", "AREF", "GND", "D13", "D12", "D11", "D10", "D9", "D8"];
const MEGA_TOP2 = ["D7", "D6", "D5", "D4", "D3", "D2", "D1", "D0"];
const MEGA_COMM = ["D14", "D15", "D16", "D17", "D18", "D19", "D20", "D21"];
const MEGA_POWER = ["NC", "IOREF", "RESET", "3V3", "5V", "GND", "GND", "VIN"];
const megaPins: PinDef[] = [
  ...row(MEGA_TOP, 8, 1, (n) => (n === "GND" ? "GND_t" : n)),
  ...row(MEGA_TOP2, 18.6, 1),
  ...row(MEGA_COMM, 27, 1),
  ...row(MEGA_POWER, 9.6, 20, (n, i) => (n === "GND" ? `GND_${i}` : n === "5V" ? "5V_p" : n)),
  ...row(Array.from({ length: 8 }, (_, i) => `A${i}`), 18.6, 20),
  ...row(Array.from({ length: 8 }, (_, i) => `A${i + 8}`), 27, 20)
];
for (let r = 0; r < 18; r++) {
  const [a, b] = r === 0 ? ["5V", "5V"] : r === 17 ? ["GND", "GND"] : [`D${22 + (r - 1) * 2}`, `D${23 + (r - 1) * 2}`];
  megaPins.push({ id: r === 0 ? "5V_a" : r === 17 ? "GND_a" : a, label: a, x: 37, y: r + 1, power: powerOf(a) }, { id: r === 0 ? "5V_b" : r === 17 ? "GND_b" : b, label: b, x: 38, y: r + 1, power: powerOf(b) });
}
export const arduinoMega: PartDef & { style: BoardStyle } = {
  type: "arduino-mega-2560", name: "Arduino Mega 2560 Rev3", category: "boards", role: "board", ...pcbSize(megaPcb), pins: pcbPins(megaPins, megaPcb),
  groups: [gnds(megaPins), ["SDA", "D20"], ["SCL", "D21"], ["5V_p", "5V_a", "5V_b", "IOREF"]],
  style: pcbStyle(megaPcb, "#00878f", {
    "IC3": { kind: "ic", name: "ATmega2560", detail: "Runs sketches using its internal flash and a 16 MHz clock." },
    "IC4": { kind: "ic", name: "ATmega16U2-MU", detail: "Bridges the USB port to the main processor UART." },
    "X2": { kind: "usb", name: "USB Type-B", detail: "Connects USB power and serial data to the host." },
    "X1": { kind: "jack", name: "2.1 mm DC barrel jack", detail: "Accepts an external supply for the VIN power path." },
    "IC1": { kind: "regulator", name: "5 V LDO regulator", detail: "Regulates the external VIN supply to 5 V." },
    "IC6": { kind: "regulator", name: "LP2985-33 (3.3 V)", detail: "Produces the 3.3 V rail from the 5 V supply." },
    "IC7": { kind: "ic", name: "LMV358", detail: "Controls automatic power selection and buffers the D13 LED." },
    "Y1": { kind: "crystal", name: "16 MHz ceramic resonator", detail: "Provides the ATmega2560 clock reference." },
    "Y2": { kind: "crystal", name: "16 MHz crystal", detail: "Provides the ATmega16U2 USB interface clock reference." },
    "RESET": { kind: "button", name: "Reset button", detail: "Restarts the ATmega2560." },
    "L": { kind: "led", name: "Yellow user LED", detail: "Indicates the buffered D13 output state.", pin: "D13" },
    "TX": { kind: "led", name: "Yellow transmit LED", detail: "Shows serial transmit activity controlled by the ATmega16U2." },
    "RX": { kind: "led", name: "Yellow receive LED", detail: "Shows serial receive activity controlled by the ATmega16U2." },
    "ON": { kind: "led", name: "Green power LED", detail: "Indicates that the 5 V rail is powered." },
    "ICSP": { kind: "connector", name: "2x3 AVR ICSP header", detail: "Exposes SPI and reset for programming the ATmega2560." },
    "ICSP1": { kind: "connector", name: "2x3 USB MCU ICSP header", detail: "Programs the ATmega16U2 USB interface firmware." },
    "RESET-EN": { kind: "jumper", name: "Auto-reset solder jumper", detail: "Enables the USB serial DTR reset path." }
  }),
  mcu: "ATmega2560, 16 MHz", run: "Pinout and wiring only. The ATmega2560 is not emulated yet.", licence: "CC BY-SA 4.0 (License.txt in Arduino's CAD files)",
  source: { label: "Arduino Mega 2560 Rev3 documentation", url: "https://docs.arduino.cc/hardware/mega-2560/" },
  docs: [{ label: "Official PCB design files", url: megaPcb.source.url }, { label: "Schematic (PDF)", url: "https://docs.arduino.cc/resources/schematics/A000067-schematics.pdf" }, { label: "Documentation", url: "https://docs.arduino.cc/hardware/mega-2560/" }],
  note: "Header order from the Arduino documentation; SDA/SCL beside AREF are the same signals as D20/D21. PCB geometry and header locations follow the official CAD layout."
};

const pico2wDatasheet = "https://pip-assets.raspberrypi.com/categories/1088-raspberry-pi-pico-2-w/documents/RP-008304-DS-4-pico-2-w-datasheet.pdf";
const pico2wSchematic = "https://datasheets.raspberrypi.com/picow/pico-2-w-schematic.pdf";
const rp2350Datasheet = "https://pip-assets.raspberrypi.com/categories/1214-rp2350/documents/RP-008373-DS-4-rp2350-datasheet.pdf";
const picoUnits = (mm: number) => mm / 2.54;
const picoAt = (mm: number) => picoUnits(mm) - 0.5;
const pico2wSwd = [9.9159, 7.3759, 4.8359].map(y => [31.2, y] as const);

function pico2wComponent(
  ref: string, value: string, packageName: string, detail: string, box: LabelBox,
  extra: Partial<BoardComponent> = {}
): BoardComponent {
  const [x, y, w, h] = box;
  return { kind: "passive", name: value, ref, value, package: packageName, detail,
    x: picoAt(x), y: picoAt(y), w: picoUnits(w), h: picoUnits(h), ...extra };
}

function pico2wTestPad(ref: string, x: number, y: number, detail: string): BoardComponent {
  return pico2wComponent(ref, "Test point", "Bare test pad", detail, [x, y, 0, 0],
    { kind: "connector", name: "Bare test pad", populated: false, side: "bottom", approx: false,
      layoutSource: pico2wDatasheet + "#page=10",
      pads: [[picoAt(x - 0.75), picoAt(y - 0.75), picoUnits(1.5), picoUnits(1.5)]] });
}

/** Fitted references transcribed from the cited revision. NC alternatives are excluded.
 * Rectangles are approximate drawing envelopes, not manufacturing footprints.
 * Unpopulated header/test copper is retained explicitly with populated: false. */
export const BOARD_ASSEMBLIES: Record<string, { source: string; layout: string; bom?: string; parts: BoardComponent[] }> = {
  "esp32-s3-devkitc-1": {
    source: "https://dl.espressif.com/dl/schematics/SCH_ESP32-S3-DevKitC-1_V1.1_20220413.pdf",
    layout: "https://dl.espressif.com/dl/schematics/PCB_ESP32-S3-DevKitC-1_V1.1_20220429.pdf",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 8.24, "y": 6.758, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C2", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 9.967, "y": 6.633, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C3", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB input decoupling.", "x": 18.735, "y": 4.318, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C6", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Enable RC delay.", "x": 8.079, "y": 4.483, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C7", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 10.556, "y": 6.458, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C8", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 9.967, "y": 6.133, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C9", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 9.967, "y": 6.983, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C10", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 9.156, "y": 6.458, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C11", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 15.046, "y": 6.478, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C12", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense filtering.", "x": 15.907, "y": 6.153, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "D1", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 20.32, "y": 5.243, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D2", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 20.45, "y": 7.591, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D3", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 20.45, "y": 7.038, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D4", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 20.45, "y": 6.638, "w": 0.24, "h": 0.16},
      {"kind": "led", "ref": "D5", "name": "3.3 V power LED", "value": "RED LED", "package": "SMD; size not specified in source", "detail": "Indicates that the 3.3 V rail is powered.", "x": 10.105, "y": 1.823, "w": 0.45, "h": 0.27, "power": "3V3"},
      {"kind": "led", "ref": "D6", "name": "Addressable RGB LED", "value": "SK68XXMINI-HS", "package": "SMD; size not specified in source", "detail": "Driven by GPIO38.", "x": 12.279, "y": 6.178, "w": 0.7, "h": 0.7, "pin": "38"},
      {"kind": "passive", "ref": "D7", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 20.32, "y": 3.493, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D8", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 20.45, "y": 2.489, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D9", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 20.45, "y": 1.89, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D10", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 20.45, "y": 1.489, "w": 0.24, "h": 0.16},
      {"kind": "connector", "ref": "J1", "name": "CON22X1", "value": "CON22X1", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 9.855, "y": 8.978, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "usb", "ref": "J2", "name": "Micro-B USB (UART)", "value": "MICRO USB", "package": "Micro-B USB receptacle", "detail": "Supplies power and connects to the USB-to-UART bridge.", "x": 21.893, "y": 6.041, "w": 2.2, "h": 2.15},
      {"kind": "connector", "ref": "J3", "name": "CON22X1", "value": "CON22X1", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 9.855, "y": -0.022, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "usb", "ref": "J4", "name": "Micro-B USB (native)", "value": "MICRO USB", "package": "Micro-B USB receptacle", "detail": "Connects native USB data and board power.", "x": 21.893, "y": 0.765, "w": 2.2, "h": 2.15},
      {"kind": "ic", "ref": "Q1", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 12.364, "y": 2.128, "w": 0.55, "h": 0.7},
      {"kind": "ic", "ref": "Q2", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 12.364, "y": 4.178, "w": 0.55, "h": 0.7},
      {"kind": "passive", "ref": "R5", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Enable pull-up.", "x": 8.064, "y": 5.278, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R7", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 15.704, "y": 2.048, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R8", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Enable routing link.", "x": 13.834, "y": 3.898, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R9", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 16.204, "y": 2.048, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R10", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 13.834, "y": 2.948, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "Power LED current limiting.", "x": 8.852, "y": 1.878, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R12", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 13.834, "y": 2.048, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R13", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Boot routing link.", "x": 13.834, "y": 4.798, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R16", "name": "1K(1%)", "value": "1K(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge reset pull-up.", "x": 16.604, "y": 6.748, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R17", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "RGB data routing link.", "x": 13.834, "y": 5.898, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R18", "name": "47.5K(1%)", "value": "47.5K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 15.704, "y": 6.748, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R19", "name": "22.1K(1%)", "value": "22.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 16.104, "y": 6.748, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R24", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Module current measurement link.", "x": 8.34, "y": 6.178, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "Boot button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 17.975, "y": 5.965, "w": 1.25, "h": 1.1, "control": {"signal": "0", "action": "boot"}},
      {"kind": "button", "ref": "SW2", "name": "Reset button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 17.975, "y": 1.879, "w": 1.25, "h": 1.1, "control": {"signal": "RST", "action": "reset"}},
      {"kind": "regulator", "ref": "U2", "name": "SGM2212-3.3XKC3G/TR", "value": "SGM2212-3.3XKC3G/TR", "package": "SOT-223-3", "detail": "Regulates the board supply to 3.3 V.", "x": 8.636, "y": 3.533, "w": 2.2, "h": 1.25, "dc": {"rail": "3V3", "maxAmps": 0.8, "source": "https://www.sg-micro.com/product/SGM2212"}},
      {"kind": "ic", "ref": "U3", "name": "CP2102N-A02-GQFN28", "value": "CP2102N-A02-GQFN28", "package": "QFN28", "detail": "Connects the UART programming interface to USB.", "x": 15.344, "y": 3.314, "w": 1.58, "h": 1.58, "dc": {"rail": "3V3", "supplyRange": [3.0, 3.6], "source": "https://www.silabs.com/documents/public/data-sheets/cp2102n-datasheet.pdf"}},
      {"kind": "module", "ref": "U4", "name": "ESP32-S3-WROOM-1", "value": "ESP32-S3-WROOM-1", "package": "Shielded module", "detail": "MCU, radio and memory module; rectangle shows the shield region.", "x": 0.08, "y": 1.41, "w": 7.4, "h": 6.1},
    ]
  },
  "esp32-c3-devkitm-1": {
    source: "https://dl.espressif.com/dl/schematics/SCH_ESP32-C3-DEVKITM-1_V1_20200915A.pdf",
    layout: "https://dl.espressif.com/dl/schematics/PCB_ESP32-C3-DEVKITM-1_V1_20200915AA.pdf",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 5.17, "y": 7.288, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C2", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 6.581, "y": 7.773, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C6", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Enable RC delay.", "x": 7.013, "y": 1.273, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C7", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 7.17, "y": 7.288, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C8", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 6.581, "y": 6.953, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C9", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 6.581, "y": 7.413, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C10", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 5.77, "y": 7.288, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C11", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 8.3, "y": 7.278, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C12", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense filtering.", "x": 9.261, "y": 6.953, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "D1", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 10.818, "y": 6.113, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D2", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 10.957, "y": 5.148, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D3", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 10.957, "y": 4.738, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D4", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 10.957, "y": 4.328, "w": 0.24, "h": 0.16},
      {"kind": "led", "ref": "D5", "name": "5 V power LED", "value": "RED LED", "package": "SMD; size not specified in source", "detail": "Indicates that the 5 V rail is powered.", "x": 10.609, "y": 7.563, "w": 0.45, "h": 0.27, "power": "5V"},
      {"kind": "led", "ref": "D6", "name": "Addressable RGB LED", "value": "SK68XXMINI-HS", "package": "SMD; size not specified in source", "detail": "Driven by GPIO8.", "x": 5.427, "y": 1.478, "w": 0.7, "h": 0.7, "pin": "8"},
      {"kind": "connector", "ref": "J1", "name": "CON15X1_2P54", "value": "CON15X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 6.558, "y": 8.978, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "usb", "ref": "J2", "name": "Micro-B USB (UART)", "value": "MICRO USB", "package": "Micro-B USB receptacle", "detail": "Supplies power and connects to the USB-to-UART bridge.", "x": 12.134, "y": 3.278, "w": 2.2, "h": 2.4},
      {"kind": "connector", "ref": "J3", "name": "CON15X1_2P54", "value": "CON15X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 6.558, "y": -0.022, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "ic", "ref": "Q1", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 10.368, "y": 1.168, "w": 0.55, "h": 0.7},
      {"kind": "ic", "ref": "Q2", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 8.828, "y": 1.168, "w": 0.55, "h": 0.7},
      {"kind": "passive", "ref": "R1", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Native USB routing link.", "x": 10.166, "y": 3.628, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R4", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Native USB routing link.", "x": 10.926, "y": 3.628, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R5", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Enable pull-up.", "x": 6.998, "y": 2.228, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R10", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 8.596, "y": 2.398, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "Power LED current limiting.", "x": 10.886, "y": 7.118, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R12", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 9.576, "y": 2.398, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R16", "name": "1K(1%)", "value": "1K(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge reset pull-up.", "x": 9.958, "y": 7.538, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R17", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "RGB data routing link.", "x": 6.638, "y": 1.268, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R18", "name": "47.5K(1%)", "value": "47.5K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 9.058, "y": 7.518, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R19", "name": "22.1K(1%)", "value": "22.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 9.458, "y": 7.518, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R20", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "GPIO8 strapping pull-up.", "x": 6.638, "y": 2.228, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R21", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 8.626, "y": 3.628, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R22", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 8.626, "y": 3.268, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "Boot button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 12.573, "y": 6.92, "w": 1.25, "h": 1.1, "control": {"signal": "9", "action": "boot"}},
      {"kind": "button", "ref": "SW2", "name": "Reset button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 12.573, "y": 0.936, "w": 1.25, "h": 1.1, "control": {"signal": "RST", "action": "reset"}},
      {"kind": "regulator", "ref": "U2", "name": "SGM2212-3.3XKC3G/TR", "value": "SGM2212-3.3XKC3G/TR", "package": "SOT-223-3", "detail": "Regulates the board supply to 3.3 V.", "x": 5.26, "y": 4.203, "w": 2.2, "h": 1.25, "dc": {"rail": "3V3", "maxAmps": 0.8, "source": "https://www.sg-micro.com/product/SGM2212"}},
      {"kind": "ic", "ref": "U3", "name": "CP2102N-A02-GQFN28", "value": "CP2102N-A02-GQFN28", "package": "QFN28", "detail": "Connects the UART programming interface to USB.", "x": 8.478, "y": 4.544, "w": 1.58, "h": 1.58, "dc": {"rail": "3V3", "supplyRange": [3.0, 3.6], "source": "https://www.silabs.com/documents/public/data-sheets/cp2102n-datasheet.pdf"}},
      {"kind": "module", "ref": "U4", "name": "ESP32-C3-MINI-1", "value": "ESP32-C3-MINI-1", "package": "Shielded module", "detail": "MCU, radio and memory module; rectangle shows the shield region.", "x": 0.08, "y": 1.88, "w": 4.4, "h": 5.2},
    ]
  },
  "esp32-c6-devkitc-1": {
    source: "https://dl.espressif.com/dl/schematics/esp32-c6-devkitc-1-schematics_v1.2.pdf",
    layout: "https://dl.espressif.com/dl/schematics/esp32-c6-devkitc-1-pcb-layout_v1.2.pdf",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 7.571, "y": 5.407, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C2", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 7.935, "y": 4.954, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C3", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB input decoupling.", "x": 14.097, "y": 4.503, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C6", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Enable RC delay.", "x": 7.399, "y": 6.602, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C7", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 9.402, "y": 6.061, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C8", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 9.585, "y": 4.954, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C9", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 8.684, "y": 4.954, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C10", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 8.795, "y": 5.407, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C11", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 11.297, "y": 5.128, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C12", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense filtering.", "x": 12.16, "y": 5.128, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "D1", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 15.584, "y": 5.259, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D2", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 15.839, "y": 6.308, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D3", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 15.839, "y": 7.69, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D4", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 15.839, "y": 7.154, "w": 0.24, "h": 0.16},
      {"kind": "led", "ref": "D5", "name": "3.3 V power LED", "value": "RED LED", "package": "SMD; size not specified in source", "detail": "Indicates that the 3.3 V rail is powered.", "x": 8.921, "y": 0.855, "w": 0.45, "h": 0.27, "power": "3V3"},
      {"kind": "led", "ref": "D6", "name": "Addressable RGB LED", "value": "WS2812B", "package": "SMD; size not specified in source", "detail": "Driven by GPIO8.", "x": 12.3, "y": 6.569, "w": 0.7, "h": 0.7, "pin": "8"},
      {"kind": "passive", "ref": "D7", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 15.584, "y": 3.478, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D8", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 15.839, "y": 2.489, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D9", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 15.839, "y": 1.634, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D10", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 15.839, "y": 1.091, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D11", "name": "1N4148W", "value": "1N4148W", "package": "SMD; size not specified in source", "detail": "RGB level-shift diode.", "x": 10.674, "y": 6.598, "w": 0.24, "h": 0.16},
      {"kind": "connector", "ref": "J1", "name": "CON16X1_2P54", "value": "CON16X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 7.029, "y": 8.979, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "usb", "ref": "J2", "name": "USB Type-C (UART)", "value": "USB_TYPEC_16P_F", "package": "USB Type-C receptacle", "detail": "Supplies power and connects to the USB-to-UART bridge.", "x": 17.087, "y": 6.238, "w": 2.2, "h": 2.15},
      {"kind": "connector", "ref": "J3", "name": "CON16X1_2P54", "value": "CON16X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 7.029, "y": -0.021, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "usb", "ref": "J4", "name": "USB Type-C (native)", "value": "USB_TYPEC_16P_F", "package": "USB Type-C receptacle", "detail": "Connects native USB data and board power.", "x": 17.087, "y": 0.569, "w": 2.2, "h": 2.15},
      {"kind": "jumper", "ref": "J5", "name": "JUMPER-2.54MM", "value": "JUMPER-2.54MM", "package": "2.54 mm 2-pin header with fitted shunt", "detail": "Module supply current measurement; factory shunt fitted.", "x": 8.074, "y": 6.673, "w": 0.65, "h": 0.8},
      {"kind": "passive", "ref": "R5", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Enable pull-up.", "x": 7.384, "y": 7.322, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R6", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "GPIO8 strapping pull-up.", "x": 10.667, "y": 5.288, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R7", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 11.945, "y": 2.095, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R8", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Enable routing link.", "x": 13.264, "y": 0.991, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R9", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 12.67, "y": 2.095, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R10", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 10.736, "y": 0.776, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "Power LED current limiting.", "x": 7.722, "y": 1.012, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R12", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 13.264, "y": 1.366, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R13", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Boot routing link.", "x": 11.277, "y": 1.642, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R15", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "USB shield grounding link.", "x": 17.399, "y": 4.398, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R16", "name": "1K(1%)", "value": "1K(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge reset pull-up.", "x": 13.07, "y": 5.223, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R17", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "RGB data routing link.", "x": 11.218, "y": 6.398, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R18", "name": "47.5K(1%)", "value": "47.5K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 12.145, "y": 5.498, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R19", "name": "22.1K(1%)", "value": "22.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 12.145, "y": 5.873, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R25", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB-C CC pull-down.", "x": 15.838, "y": 8.06, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R26", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB-C CC pull-down.", "x": 15.838, "y": 6.701, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R27", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB-C CC pull-down.", "x": 15.838, "y": 2.056, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R28", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB-C CC pull-down.", "x": 15.838, "y": 0.678, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R29", "name": "4.7K(1%)", "value": "4.7K(1%)", "package": "SMD; size not specified in source", "detail": "RGB level-shift pull-up.", "x": 11.218, "y": 7.173, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R30", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download routing link.", "x": 11.277, "y": 0.946, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "Boot button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 14.081, "y": 1.96, "w": 1.25, "h": 1.1, "control": {"signal": "9", "action": "boot"}},
      {"kind": "button", "ref": "SW2", "name": "Reset button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 14.081, "y": 5.897, "w": 1.25, "h": 1.1, "control": {"signal": "RST", "action": "reset"}},
      {"kind": "regulator", "ref": "U2", "name": "SGM2212-3.3XKC3G/TR", "value": "SGM2212-3.3XKC3G/TR", "package": "SOT-223-3", "detail": "Regulates the board supply to 3.3 V.", "x": 7.264, "y": 2.446, "w": 2.2, "h": 1.25, "dc": {"rail": "3V3", "maxAmps": 0.8, "source": "https://www.sg-micro.com/product/SGM2212"}},
      {"kind": "ic", "ref": "U3", "name": "CP2102N-A02-GQFN28", "value": "CP2102N-A02-GQFN28", "package": "QFN28", "detail": "Connects the UART programming interface to USB.", "x": 11.72, "y": 2.749, "w": 1.58, "h": 1.58, "dc": {"rail": "3V3", "supplyRange": [3.0, 3.6], "source": "https://www.silabs.com/documents/public/data-sheets/cp2102n-datasheet.pdf"}},
      {"kind": "module", "ref": "U4", "name": "ESP32-C6-WROOM-1", "value": "ESP32-C6-WROOM-1", "package": "Shielded module", "detail": "MCU, radio and memory module; rectangle shows the shield region.", "x": 0.08, "y": 1.61, "w": 6.8, "h": 5.7},
      {"kind": "ic", "ref": "U6", "name": "BC847BDW1T1G(Dual NPN)", "value": "BC847BDW1T1G(Dual NPN)", "package": "SOT-363", "detail": "Automatic download dual transistor.", "x": 12.077, "y": 0.846, "w": 0.55, "h": 0.7},
    ]
  },
  "esp32-devkitm-1": {
    source: "https://dl.espressif.com/dl/schematics/SCH_ESP32-DEVKITM-1_V1_20200910A.pdf",
    layout: "https://dl.espressif.com/dl/schematics/PCB_ESP32-DevKitM-1_V1_20200910AE.pdf",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 5.773, "y": 6.83, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C2", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 7.233, "y": 7.005, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C6", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Enable RC delay.", "x": 5.983, "y": 1.505, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C7", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 7.873, "y": 6.83, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C8", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 7.233, "y": 6.505, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C9", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 7.233, "y": 7.355, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C10", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 6.373, "y": 6.83, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C11", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 9.773, "y": 6.88, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C12", "name": "1uF/16V(10%)", "value": "1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense filtering.", "x": 10.633, "y": 6.555, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "D1", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 12.89, "y": 6.555, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D2", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 13.039, "y": 5.25, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D3", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 13.039, "y": 4.75, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D4", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 13.039, "y": 4.25, "w": 0.24, "h": 0.16},
      {"kind": "led", "ref": "D5", "name": "3.3 V power LED", "value": "RED LED", "package": "SMD; size not specified in source", "detail": "Indicates that the 3.3 V rail is powered.", "x": 7.571, "y": 1.695, "w": 0.45, "h": 0.27, "power": "3V3"},
      {"kind": "connector", "ref": "J1", "name": "CON17X1_2P54", "value": "CON17X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 7.5, "y": 8.98, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "usb", "ref": "J2", "name": "Micro-B USB (UART)", "value": "MICRO USB", "package": "Micro-B USB receptacle", "detail": "Supplies power and connects to the USB-to-UART bridge.", "x": 14.246, "y": 3.28, "w": 2.2, "h": 2.4},
      {"kind": "connector", "ref": "J3", "name": "CON17X1_2P54", "value": "CON17X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 7.5, "y": -0.02, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "ic", "ref": "Q1", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 12.26, "y": 1.73, "w": 0.55, "h": 0.7},
      {"kind": "ic", "ref": "Q2", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 10.26, "y": 1.73, "w": 0.55, "h": 0.7},
      {"kind": "passive", "ref": "R5", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Enable pull-up.", "x": 5.968, "y": 1.95, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R10", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 11.43, "y": 2.4, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "Power LED current limiting.", "x": 6.68, "y": 1.75, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R12", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 11.43, "y": 1.6, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R16", "name": "1K(1%)", "value": "1K(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge reset pull-up.", "x": 11.33, "y": 7.15, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R18", "name": "47.5K(1%)", "value": "47.5K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 10.43, "y": 7.15, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R19", "name": "22.1K(1%)", "value": "22.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 10.83, "y": 7.15, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R21", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 9.33, "y": 2.4, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R22", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 9.33, "y": 1.6, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "Boot button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 14.696, "y": 6.73, "w": 1.25, "h": 1.1, "control": {"signal": "0", "action": "boot"}},
      {"kind": "button", "ref": "SW2", "name": "Reset button", "value": "NTC013-AT1J-A160T", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 14.696, "y": 1.13, "w": 1.25, "h": 1.1, "control": {"signal": "RST", "action": "reset"}},
      {"kind": "regulator", "ref": "U2", "name": "SGM2212-3.3XKC3G/TR", "value": "SGM2212-3.3XKC3G/TR", "package": "SOT-223-3", "detail": "Regulates the board supply to 3.3 V.", "x": 5.902, "y": 3.655, "w": 2.2, "h": 1.25, "dc": {"rail": "3V3", "maxAmps": 0.8, "source": "https://www.sg-micro.com/product/SGM2212"}},
      {"kind": "ic", "ref": "U3", "name": "CP2102N-A02-GQFN28", "value": "CP2102N-A02-GQFN28", "package": "QFN28", "detail": "Connects the UART programming interface to USB.", "x": 10.02, "y": 3.965, "w": 1.58, "h": 1.58, "dc": {"rail": "3V3", "supplyRange": [3.0, 3.6], "source": "https://www.silabs.com/documents/public/data-sheets/cp2102n-datasheet.pdf"}},
      {"kind": "module", "ref": "U4", "name": "ESP32-MINI-1", "value": "ESP32-MINI-1", "package": "Shielded module", "detail": "MCU, radio and memory module; rectangle shows the shield region.", "x": 0.08, "y": 1.776, "w": 4.6, "h": 5.4},
    ]
  },
  "esp32-s2-saola-1": {
    source: "https://dl.espressif.com/dl/schematics/ESP32-S2-SAOLA-1_V1.1_schematics.pdf",
    layout: "https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s2/esp32-s2-saola-1/user_guide_v1.2.html#description-of-components",
    parts: [
      {"kind": "passive", "ref": "C17", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB input decoupling.", "x": 17.16, "y": 3.05, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C18", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 14.26, "y": 6.65, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C19", "name": "1uF/10V(20%)", "value": "1uF/10V(20%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense filtering.", "x": 14.775, "y": 3.925, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C22", "name": "1uF/10V(20%)", "value": "1uF/10V(20%)", "package": "SMD; size not specified in source", "detail": "Enable RC delay.", "x": 9.275, "y": 6.925, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C23", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 10.18, "y": 5.25, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C24", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 11.26, "y": 7.25, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C25", "name": "0.1uF/16V(10%)", "value": "0.1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 10.875, "y": 7.325, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C26", "name": "0.1uF/16V(10%)", "value": "0.1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 10.375, "y": 4.725, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C27", "name": "22pF/50V(5%)", "value": "22pF/50V(5%)", "package": "SMD; size not specified in source", "detail": "Reserved native USB shunt capacitor.", "x": 17.375, "y": 5.825, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C28", "name": "22pF/50V(5%)", "value": "22pF/50V(5%)", "package": "SMD; size not specified in source", "detail": "Reserved native USB shunt capacitor.", "x": 17.375, "y": 6.425, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C29", "name": "0.1uF/16V(10%)", "value": "0.1uF/16V(10%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 8.875, "y": 6.425, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C30", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 8.76, "y": 5.75, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C31", "name": "10uF/25V(20%)", "value": "10uF/25V(20%)", "package": "SMD; size not specified in source", "detail": "RGB supply decoupling.", "x": 15.86, "y": 6.95, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "D1", "name": "1N5819HW-7-F", "value": "1N5819HW-7-F", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 16.525, "y": 3.075, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D2", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 18.08, "y": 3.92, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D3", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 18.08, "y": 4.42, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D4", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 18.08, "y": 4.92, "w": 0.24, "h": 0.16},
      {"kind": "led", "ref": "D5", "name": "3.3 V power LED", "value": "RED_LED", "package": "SMD; size not specified in source", "detail": "Indicates that the 3.3 V rail is powered.", "x": 11.675, "y": 1.965, "w": 0.45, "h": 0.27, "power": "3V3"},
      {"kind": "usb", "ref": "J1", "name": "Micro-B USB (UART)", "value": "Micro USB 5P Female", "package": "Micro-B USB receptacle", "detail": "Supplies power and connects to the USB-to-UART bridge.", "x": 18.9, "y": 3.8, "w": 2.2, "h": 2.4},
      {"kind": "connector", "ref": "J2", "name": "CON21X1_2P54", "value": "CON21X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 10, "y": 10, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "connector", "ref": "J3", "name": "CON21X1_2P54", "value": "CON21X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 10, "y": 0, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "ic", "ref": "Q1", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 13.725, "y": 1.85, "w": 0.55, "h": 0.7},
      {"kind": "ic", "ref": "Q2", "name": "L8050QLT1G", "value": "L8050QLT1G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 15.525, "y": 1.85, "w": 0.55, "h": 0.7},
      {"kind": "passive", "ref": "R7", "name": "5.1K(1%)", "value": "5.1K(1%)", "package": "SMD; size not specified in source", "detail": "Power LED current limiting.", "x": 10.66, "y": 2.02, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R18", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 13.76, "y": 3.32, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R19", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 15.56, "y": 3.32, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R23", "name": "22.1K(1%)", "value": "22.1K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 13.96, "y": 3.92, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R24", "name": "47.5K(1%)", "value": "47.5K(1%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 14.36, "y": 3.92, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R28", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Enable routing link.", "x": 12.76, "y": 2.12, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R29", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "Boot routing link.", "x": 16.66, "y": 1.72, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R30", "name": "1K(1%)", "value": "1K(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge reset pull-up.", "x": 15.96, "y": 3.92, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R34", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 14.86, "y": 7.02, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R35", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 15.46, "y": 7.02, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R36", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "Enable pull-up.", "x": 9.26, "y": 7.52, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R38", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge routing link.", "x": 17.36, "y": 7.02, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R39", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "USB bridge routing link.", "x": 17.36, "y": 7.62, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R40", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "RGB data routing link.", "x": 14.36, "y": 8.12, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R41", "name": "0(1%)", "value": "0(1%)", "package": "SMD; size not specified in source", "detail": "GPIO18 header routing link.", "x": 14.36, "y": 8.72, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R42", "name": "10K(1%)", "value": "10K(1%)", "package": "SMD; size not specified in source", "detail": "GPIO18 pull-up.", "x": 9.26, "y": 8.12, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "Boot button", "value": "NTC013-AA1J-A160T", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 18.875, "y": 7.85, "w": 1.25, "h": 1.1, "control": {"signal": "0", "action": "boot"}},
      {"kind": "button", "ref": "SW2", "name": "Reset button", "value": "NTC013-AA1J-A160T", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 18.875, "y": 1.05, "w": 1.25, "h": 1.1, "control": {"signal": "RST", "action": "reset"}},
      {"kind": "module", "ref": "U1", "name": "ESP32-S2-WROVER", "value": "ESP32-S2_Module", "package": "Shielded module", "detail": "MCU, radio and memory module; rectangle shows the shield region.", "x": 0.7, "y": 1.9, "w": 8.0, "h": 6.2},
      {"kind": "ic", "ref": "U4", "name": "CP2102N-A02-GQFN28", "value": "CP2102N-A02-GQFN28", "package": "QFN28", "detail": "Connects the UART programming interface to USB.", "x": 14.41, "y": 4.81, "w": 1.58, "h": 1.58, "dc": {"rail": "3V3", "supplyRange": [3.0, 3.6], "source": "https://www.silabs.com/documents/public/data-sheets/cp2102n-datasheet.pdf"}},
      {"kind": "regulator", "ref": "U5", "name": "SGM2212-3.3XKC3G/TR", "value": "SGM2212-3.3XKC3G/TR", "package": "SOT-223-3", "detail": "Regulates the board supply to 3.3 V.", "x": 10.7, "y": 4.975, "w": 2.2, "h": 1.25, "dc": {"rail": "3V3", "maxAmps": 0.8, "source": "https://www.sg-micro.com/product/SGM2212"}},
      {"kind": "led", "ref": "u6", "name": "Addressable RGB LED", "value": "RGB LED", "package": "SMD; size not specified in source", "detail": "Driven by GPIO18.", "x": 15.75, "y": 7.85, "w": 0.7, "h": 0.7, "pin": "18"},
    ]
  },
  "esp32-devkitc-v4": {
    source: "https://dl.espressif.com/dl/schematics/esp32_devkitc_v4-sch.pdf",
    layout: "https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html#functional-description",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "22uF/10V(20%)", "value": "22uF/10V(20%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 7.98, "y": 3.35, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C3", "name": "22uF/10V(20%)", "value": "22uF/10V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator output decoupling.", "x": 7.98, "y": 2.55, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C9", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Enable RC delay.", "x": 8.215, "y": 6.825, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C14", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Boot switch filtering.", "x": 2.675, "y": 8.225, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C15", "name": "Not fitted", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Footprint not fitted; absent from the official BOM.", "x": 2.675, "y": 2.625, "w": 0, "h": 0, "populated": false},
      {"kind": "passive", "ref": "C19", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 5.775, "y": 3.625, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C20", "name": "4.7uF/6.3V(10%)", "value": "4.7uF/6.3V(10%)", "package": "SMD; size not specified in source", "detail": "USB bridge supply decoupling.", "x": 4.775, "y": 3.625, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C21", "name": "22uF/10V(20%)", "value": "22uF/10V(20%)", "package": "SMD; size not specified in source", "detail": "Regulator input decoupling.", "x": 6.26, "y": 2.55, "w": 0.48, "h": 0.3},
      {"kind": "passive", "ref": "C22", "name": "0.1uF/50V(10%)", "value": "0.1uF/50V(10%)", "package": "SMD; size not specified in source", "detail": "Module supply decoupling.", "x": 8.215, "y": 6.465, "w": 0.25, "h": 0.15},
      {"kind": "led", "ref": "D1", "name": "5 V power LED", "value": "RED LED", "package": "SMD; size not specified in source", "detail": "Indicates that the 5 V rail is powered.", "x": 4.775, "y": 2.565, "w": 0.45, "h": 0.27, "power": "5V"},
      {"kind": "module", "ref": "D2", "name": "ESP32-WROOM-32", "value": "ESP-WROOM-32", "package": "Shielded module", "detail": "MCU, radio and memory module; rectangle shows the shield region.", "x": 8.55, "y": 2.2, "w": 10.5, "h": 6.4},
      {"kind": "passive", "ref": "D3", "name": "BAT760-7", "value": "BAT760-7", "package": "SMD; size not specified in source", "detail": "USB supply isolation diode.", "x": 2.525, "y": 3.675, "w": 0.55, "h": 0.25},
      {"kind": "passive", "ref": "D4", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 2.98, "y": 5.02, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D5", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 2.98, "y": 5.52, "w": 0.24, "h": 0.16},
      {"kind": "passive", "ref": "D6", "name": "LESD5D5.0CT1G", "value": "LESD5D5.0CT1G", "package": "SMD; size not specified in source", "detail": "USB transient protection.", "x": 2.98, "y": 6.02, "w": 0.24, "h": 0.16},
      {"kind": "usb", "ref": "J1", "name": "Micro-B USB (UART)", "value": "USB_CON8", "package": "Micro-B USB receptacle", "detail": "Supplies power and connects to the USB-to-UART bridge.", "x": -0.4, "y": 4.4, "w": 2.2, "h": 2.4},
      {"kind": "connector", "ref": "J2", "name": "CON19X1_2P54", "value": "CON19X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 10, "y": 1, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "connector", "ref": "J3", "name": "CON19X1_2P54", "value": "CON19X1_2P54", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 10, "y": 10, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "ic", "ref": "Q1", "name": "SS8050-G", "value": "SS8050-G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 4.725, "y": 7.95, "w": 0.55, "h": 0.7},
      {"kind": "ic", "ref": "Q2", "name": "SS8050-G", "value": "SS8050-G", "package": "SOT-23", "detail": "Automatic download transistor.", "x": 7.425, "y": 7.95, "w": 0.55, "h": 0.7},
      {"kind": "passive", "ref": "R2", "name": "2K(5%)", "value": "2K(5%)", "package": "SMD; size not specified in source", "detail": "Power LED current limiting.", "x": 3.96, "y": 2.62, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "10K(5%)", "value": "10K(5%)", "package": "SMD; size not specified in source", "detail": "Enable pull-up.", "x": 8.2, "y": 4.78, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R17", "name": "0R(5%)", "value": "0R(5%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 5.76, "y": 6.92, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R18", "name": "0R(5%)", "value": "0R(5%)", "package": "SMD; size not specified in source", "detail": "UART routing link.", "x": 4.06, "y": 6.92, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R21", "name": "10K(5%)", "value": "10K(5%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 4.86, "y": 7.52, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R22", "name": "10K(5%)", "value": "10K(5%)", "package": "SMD; size not specified in source", "detail": "Automatic download base resistor.", "x": 7.56, "y": 7.52, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R24", "name": "2K(5%)", "value": "2K(5%)", "package": "SMD; size not specified in source", "detail": "USB bridge reset pull-up.", "x": 6.26, "y": 3.62, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R25", "name": "22.1K(5%)", "value": "22.1K(5%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 3.36, "y": 4.22, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R26", "name": "47.5K(5%)", "value": "47.5K(5%)", "package": "SMD; size not specified in source", "detail": "USB VBUS sense divider.", "x": 3.96, "y": 4.22, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "Boot button", "value": "Momentary switch", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 1.275, "y": 7.85, "w": 1.25, "h": 1.1, "control": {"signal": "IO0", "action": "boot"}},
      {"kind": "button", "ref": "SW2", "name": "Reset button", "value": "Momentary switch", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 1.275, "y": 2.15, "w": 1.25, "h": 1.1, "control": {"signal": "EN", "action": "reset"}},
      {"kind": "ic", "ref": "U1", "name": "CP2102N-A01-GQFN28", "value": "CP2102N-A01-GQFN28", "package": "QFN28", "detail": "Connects the UART programming interface to USB.", "x": 3.71, "y": 5.01, "w": 1.58, "h": 1.58, "dc": {"rail": "3V3", "supplyRange": [3.0, 3.6], "source": "https://www.silabs.com/documents/public/data-sheets/cp2102n-datasheet.pdf"}},
      {"kind": "regulator", "ref": "U2", "name": "AMS1117-3.3", "value": "AMS1117-3.3", "package": "SOT-223", "detail": "Regulates the board supply to 3.3 V.", "x": 6.24, "y": 5.175, "w": 2.2, "h": 1.25, "dc": {"rail": "3V3", "maxAmps": 1, "source": "https://www.advanced-monolithic.com/pdf/ds1117.pdf"}},
    ]
  },
  "stm32-blue-pill": {
    source: "https://stm32-base.org/assets/pdf/boards/original-schematic-STM32F103C8T6-Blue_Pill.pdf",
    layout: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill#pictures",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "100nF", "value": "100nF", "package": "0603", "detail": "SWD supply decoupling.", "x": 1.575, "y": 3.925, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C2", "name": "1uF", "value": "1uF", "package": "0603", "detail": "Reset RC delay.", "x": 17.275, "y": 3.125, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C3", "name": "100nF", "value": "100nF", "package": "0603", "detail": "Supply bypass capacitor.", "x": 8.775, "y": 5.625, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C4", "name": "100nF", "value": "100nF", "package": "0603", "detail": "Supply bypass capacitor.", "x": 11.975, "y": 5.625, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C5", "name": "1uF", "value": "1uF", "package": "0805", "detail": "Regulator input decoupling.", "x": 18.575, "y": 4.325, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C6", "name": "10uF", "value": "10uF", "package": "0805", "detail": "Regulator output decoupling.", "x": 18.175, "y": 5.725, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C7", "name": "100nF", "value": "100nF", "package": "0603", "detail": "Regulator input decoupling.", "x": 19.475, "y": 4.025, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C8", "name": "100nF", "value": "100nF", "package": "0603", "detail": "Regulator output decoupling.", "x": 17.475, "y": 5.725, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C9", "name": "20p", "value": "20p", "package": "0603", "detail": "RTC crystal load capacitor.", "x": 4.675, "y": 5.525, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C10", "name": "100nF", "value": "100nF", "package": "0603", "detail": "Supply bypass capacitor.", "x": 8.875, "y": 1.925, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C11", "name": "100nF", "value": "100nF", "package": "0603", "detail": "Supply bypass capacitor.", "x": 11.975, "y": 1.925, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C12", "name": "20p", "value": "20p", "package": "0603", "detail": "RTC crystal load capacitor.", "x": 4.075, "y": 5.525, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C13", "name": "20p", "value": "20p", "package": "0603", "detail": "Main crystal load capacitor.", "x": 6.275, "y": 5.525, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C14", "name": "20p", "value": "20p", "package": "0603", "detail": "Main crystal load capacitor.", "x": 7.875, "y": 5.525, "w": 0.25, "h": 0.15},
      {"kind": "passive", "ref": "C15", "name": "22nF", "value": "22nF", "package": "0603", "detail": "Regulator bypass capacitor.", "x": 18.775, "y": 3.525, "w": 0.25, "h": 0.15},
      {"kind": "led", "ref": "D1", "name": "3.3 V power LED", "value": "LED", "package": "Package not specified in source", "detail": "Indicates that the 3.3 V rail is powered.", "x": 2.475, "y": 5.265, "w": 0.45, "h": 0.27, "power": "3V3"},
      {"kind": "led", "ref": "D2", "name": "User LED", "value": "LED", "package": "Package not specified in source", "detail": "Lights when PC13 sinks current at logic low.", "x": 2.475, "y": 2.065, "w": 0.45, "h": 0.27, "pin": "C13", "activeLow": true},
      {"kind": "jumper", "ref": "P1", "name": "Header 3X2", "value": "Header 3X2", "package": "2.54 mm 2x3 header with two shunts", "detail": "BOOT0 and BOOT1 selectors.", "x": 15.1, "y": 4.75, "w": 2, "h": 1.1},
      {"kind": "connector", "ref": "P2", "name": "SWD", "value": "SWD", "package": "2.54 mm 1x4 header", "detail": "SWD programming header.", "x": 0.05, "y": 2.8, "w": 0.5, "h": 2.4},
      {"kind": "connector", "ref": "P3", "name": "Header 20", "value": "Header 20", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 1, "y": 1, "w": 0, "h": 0, "headerIndex": 0},
      {"kind": "connector", "ref": "P4", "name": "Header 20", "value": "Header 20", "package": "2.54 mm header", "detail": "GPIO and supply header.", "x": 1, "y": 7, "w": 0, "h": 0, "headerIndex": 1},
      {"kind": "passive", "ref": "R1", "name": "510R", "value": "510R", "package": "0603", "detail": "Power LED current limiting.", "x": 3.56, "y": 5.32, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R2", "name": "10K,0603", "value": "10K", "package": "0603", "detail": "Reset pull-up.", "x": 17.16, "y": 2.42, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R3", "name": "100K,0603", "value": "100K", "package": "0603", "detail": "BOOT0 series resistor.", "x": 14.56, "y": 5.72, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R4", "name": "100K,0603", "value": "100K", "package": "0603", "detail": "BOOT1 series resistor.", "x": 13.86, "y": 5.72, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R5", "name": "510R", "value": "510R", "package": "0603", "detail": "User LED current limiting.", "x": 3.56, "y": 2.12, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R6", "name": "1M", "value": "1M", "package": "Package not specified in source", "detail": "Main oscillator feedback resistor.", "x": 7.16, "y": 5.42, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R9", "name": "20R,0603", "value": "20R", "package": "0603", "detail": "USB series termination.", "x": 19.26, "y": 2.02, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R10", "name": "4.7k,0603", "value": "4.7k", "package": "0603", "detail": "USB D+ pull-up to 5 V in the published open schematic.", "x": 18.56, "y": 2.02, "w": 0.28, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "20R,0603", "value": "20R", "package": "0603", "detail": "USB series termination.", "x": 19.26, "y": 2.62, "w": 0.28, "h": 0.16},
      {"kind": "button", "ref": "REST", "name": "Reset button", "value": "Momentary switch", "package": "Tactile switch", "detail": "Pulls the reset signal low.", "x": 15.475, "y": 2.25, "w": 1.25, "h": 1.1, "control": {"signal": "RESET", "action": "reset"}},
      {"kind": "regulator", "ref": "U1", "name": "RT9193-33", "value": "RT9193-33", "package": "SOT-23-5", "detail": "Regulates the board supply to 3.3 V.", "x": 18.6, "y": 4.7, "w": 1, "h": 1, "dc": {"rail": "3V3", "maxAmps": 0.3, "source": "https://www.richtek.com/assets/product_file/RT9193/DS9193-18.pdf"}},
      {"kind": "ic", "ref": "U2", "name": "STM32F103C8T6", "value": "STM32F103C8T6", "package": "LQFP48", "detail": "Cortex-M3 microcontroller.", "x": 9.1, "y": 2.4, "w": 2.8, "h": 2.8},
      {"kind": "usb", "ref": "U3", "name": "Micro-B USB (native)", "value": "USB-mrico", "package": "Micro-B USB receptacle", "detail": "Connects native USB data and board power.", "x": 19.9, "y": 2.8, "w": 2.2, "h": 2.4},
      {"kind": "crystal", "ref": "Y2", "name": "8MHz", "value": "8MHz", "package": "Package not specified in source", "detail": "Main clock reference.", "x": 5.85, "y": 3.15, "w": 2.5, "h": 1.1},
      {"kind": "crystal", "ref": "Y3", "name": "32.768K", "value": "32.768K", "package": "Package not specified in source", "detail": "RTC clock reference.", "x": 4.05, "y": 3.35, "w": 1.5, "h": 0.7},
    ]
  },
  "raspberry-pi-pico": {
    source: "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf",
    layout: "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf#page=26",
    bom: "https://datasheets.raspberrypi.com/pico/RPi-Pico-R3-PUBLIC-20200119.zip",
    parts: [
      {"kind": "passive", "ref": "C1", "name": "47u", "value": "47u", "package": "M2012", "detail": "Buck-boost input decoupling.", "x": 2.669, "y": 2.177, "w": 0.32, "h": 0.64},
      {"kind": "passive", "ref": "C2", "name": "47u", "value": "47u", "package": "M2012", "detail": "Buck-boost output decoupling.", "x": 4.605, "y": 2.177, "w": 0.32, "h": 0.64},
      {"kind": "passive", "ref": "C3", "name": "1n", "value": "1n", "package": "M0603", "detail": "VSYS sense filtering.", "x": 5.763, "y": 1.173, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C4", "name": "100n", "value": "100n", "package": "M0603", "detail": "Supply bypass capacitor.", "x": 8.602, "y": 5.281, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C5", "name": "100n", "value": "100n", "package": "M0603", "detail": "Supply bypass capacitor.", "x": 10.073, "y": 5.281, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C6", "name": "100n", "value": "100n", "package": "M0603", "detail": "Supply bypass capacitor.", "x": 10.228, "y": 1.689, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C7", "name": "100n", "value": "100n", "package": "M0603", "detail": "Supply bypass capacitor.", "x": 8.524, "y": 1.767, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C8", "name": "100n", "value": "100n", "package": "M0603", "detail": "Supply bypass capacitor.", "x": 11.596, "y": 3.498, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C9", "name": "100n", "value": "100n", "package": "M0603", "detail": "Supply bypass capacitor.", "x": 11.596, "y": 3.214, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C10", "name": "100n", "value": "100n", "package": "M0603", "detail": "Core regulator input decoupling.", "x": 7.647, "y": 3.498, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C11", "name": "100n", "value": "100n", "package": "M0603", "detail": "Core regulator output decoupling.", "x": 7.647, "y": 3.782, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C12", "name": "2u2", "value": "2u2", "package": "M1005", "detail": "USB supply decoupling.", "x": 7.658, "y": 2.621, "w": 0.15, "h": 0.32},
      {"kind": "passive", "ref": "C13", "name": "2u2", "value": "2u2", "package": "M1005", "detail": "ADC supply decoupling.", "x": 7.658, "y": 1.639, "w": 0.15, "h": 0.32},
      {"kind": "passive", "ref": "C14", "name": "2u2", "value": "2u2", "package": "M1005", "detail": "Core regulator output decoupling.", "x": 7.658, "y": 2.26, "w": 0.15, "h": 0.32},
      {"kind": "passive", "ref": "C15", "name": "100n", "value": "100n", "package": "M0603", "detail": "Flash supply decoupling.", "x": 6.021, "y": 4.997, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C16", "name": "15p", "value": "15p", "package": "M0603", "detail": "Main crystal load capacitor.", "x": 13.273, "y": 5.307, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C17", "name": "15p", "value": "15p", "package": "M0603", "detail": "Main crystal load capacitor.", "x": 12.834, "y": 3.524, "w": 0.12, "h": 0.22},
      {"kind": "passive", "ref": "C18", "name": "2u2", "value": "2u2", "package": "M1005", "detail": "Flash supply decoupling.", "x": 8.277, "y": 5.36, "w": 0.15, "h": 0.32},
      {"kind": "passive", "ref": "D1", "name": "MBR120VLSFT1G", "value": "MBR120VLSFT1G", "package": "SOD-123FL", "detail": "USB supply isolation diode.", "x": 1.832, "y": 1.158, "w": 0.55, "h": 0.25},
      {"kind": "led", "ref": "D2", "name": "Green user LED", "value": "Green", "package": "LED, SMT, Green, M1608", "detail": "Driven by GP25, which is not on a header.", "x": 1.159, "y": 5.747, "w": 0.45, "h": 0.27, "pin": "GP25"},
      {"kind": "connector", "ref": "J0", "name": "CON_PICO_40W", "value": "CON_PICO_40W", "package": "Bare plated header pads", "detail": "Unpopulated header pads.", "x": 0.04, "y": 0.13, "w": 0, "h": 0, "populated": false},
      {"kind": "usb", "ref": "J1", "name": "Micro-B USB (native)", "value": "690-005-298-486", "package": "Micro-B USB receptacle", "detail": "Connects native USB data and board power.", "x": -0.929, "y": 2.434, "w": 2.2, "h": 2.4},
      {"kind": "connector", "ref": "J2", "name": "CON_PICO_3W", "value": "CON_PICO_3W", "package": "Bare plated header pads", "detail": "Unpopulated SWD debug pads.", "x": 19.0, "y": 3.64, "w": 0, "h": 0, "populated": false, "pads": [[18.75, 2.89, 0.25, 0.25], [18.75, 3.515, 0.25, 0.25], [18.75, 4.140000000000001, 0.25, 0.25]]},
      {"kind": "inductor", "ref": "L1", "name": "2u2", "value": "2u2", "package": "M2520", "detail": "Buck-boost energy storage inductor.", "x": 3.309, "y": 0.908, "w": 0.95, "h": 0.75},
      {"kind": "ic", "ref": "Q1", "name": "DMG1012T", "value": "DMG1012T", "package": "SOT-523", "detail": "ADC power-off isolation MOSFET.", "x": 6.503, "y": 0.752, "w": 0.55, "h": 0.7},
      {"kind": "passive", "ref": "R1", "name": "10K", "value": "10K", "package": "M1005", "detail": "VBUS detection divider.", "x": 9.725, "y": 1.151, "w": 0.3, "h": 0.16},
      {"kind": "passive", "ref": "R2", "name": "100K", "value": "100K", "package": "M1005", "detail": "Buck-boost enable pull-up.", "x": 2.06, "y": 2.185, "w": 0.3, "h": 0.16},
      {"kind": "passive", "ref": "R3", "name": "470R", "value": "470R", "package": "M1005", "detail": "User LED current limiting.", "x": 2.37, "y": 4.613, "w": 0.3, "h": 0.16},
      {"kind": "passive", "ref": "R5", "name": "200K", "value": "200K", "package": "M1005", "detail": "VSYS sense divider.", "x": 5.743, "y": 0.745, "w": 0.16, "h": 0.3},
      {"kind": "passive", "ref": "R6", "name": "100K", "value": "100K", "package": "M1005", "detail": "VSYS sense divider.", "x": 7.653, "y": 0.952, "w": 0.16, "h": 0.3},
      {"kind": "passive", "ref": "R7", "name": "200R", "value": "200R", "package": "M1608", "detail": "ADC reference filter resistor.", "x": 5.898, "y": 1.753, "w": 0.16, "h": 0.3},
      {"kind": "passive", "ref": "R8", "name": "100K", "value": "100K", "package": "M1005", "detail": "Power-save pull-down.", "x": 1.957, "y": 4.613, "w": 0.3, "h": 0.16},
      {"kind": "passive", "ref": "R9", "name": "1R", "value": "1R", "package": "M1005", "detail": "ADC supply filter resistor.", "x": 7.413, "y": 1.314, "w": 0.16, "h": 0.3},
      {"kind": "passive", "ref": "R10", "name": "5K6", "value": "5K6", "package": "M1005", "detail": "VBUS detection divider.", "x": 9.389, "y": 1.151, "w": 0.3, "h": 0.16},
      {"kind": "passive", "ref": "R11", "name": "1K", "value": "1K", "package": "M1005", "detail": "BOOTSEL flash select isolation.", "x": 6.62, "y": 5.654, "w": 0.16, "h": 0.3},
      {"kind": "passive", "ref": "R12", "name": "27R", "value": "27R", "package": "M0603", "detail": "USB series termination.", "x": 7.652, "y": 3.214, "w": 0.11, "h": 0.22},
      {"kind": "passive", "ref": "R13", "name": "27R", "value": "27R", "package": "M0603", "detail": "USB series termination.", "x": 7.492, "y": 2.955, "w": 0.11, "h": 0.22},
      {"kind": "passive", "ref": "R14", "name": "1K", "value": "1K", "package": "M1005", "detail": "Main oscillator series resistor.", "x": 12.097, "y": 3.993, "w": 0.3, "h": 0.16},
      {"kind": "button", "ref": "SW1", "name": "BOOTSEL", "value": "TP-1221U-K9K5325", "package": "Tactile switch", "detail": "Pulls the boot signal low at startup.", "x": 3.598, "y": 4.453, "w": 1.25, "h": 1.1, "control": {"signal": "QSPI_SS", "action": "boot"}},
      {"kind": "connector", "ref": "TP1", "name": "Bare test pad", "value": "Test point", "package": "Bare test pad", "detail": "USB ground test pad.", "x": 0.65, "y": 3.64, "w": 0, "h": 0, "populated": false, "side": "bottom", "pads": [[0.55, 3.54, 0.2, 0.2]]},
      {"kind": "connector", "ref": "TP2", "name": "Bare test pad", "value": "Test point", "package": "Bare test pad", "detail": "USB D- test pad.", "x": 1.4, "y": 3.35, "w": 0, "h": 0, "populated": false, "side": "bottom", "pads": [[1.3, 3.25, 0.2, 0.2]]},
      {"kind": "connector", "ref": "TP3", "name": "Bare test pad", "value": "Test point", "package": "Bare test pad", "detail": "USB D+ test pad.", "x": 1.4, "y": 3.95, "w": 0, "h": 0, "populated": false, "side": "bottom", "pads": [[1.3, 3.85, 0.2, 0.2]]},
      {"kind": "connector", "ref": "TP4", "name": "Bare test pad", "value": "Test point", "package": "Bare test pad", "detail": "SMPS power-save test pad; do not use externally.", "x": 4.8, "y": 5.8, "w": 0, "h": 0, "populated": false, "side": "bottom", "pads": [[4.7, 5.7, 0.2, 0.2]]},
      {"kind": "connector", "ref": "TP5", "name": "Bare test pad", "value": "Test point", "package": "Bare test pad", "detail": "GPIO25 LED test pad; use with care.", "x": 2.2, "y": 6.1, "w": 0, "h": 0, "populated": false, "side": "bottom", "pads": [[2.1, 6.0, 0.2, 0.2]]},
      {"kind": "connector", "ref": "TP6", "name": "Bare test pad", "value": "Test point", "package": "Bare test pad", "detail": "BOOTSEL test pad.", "x": 5.8, "y": 5.8, "w": 0, "h": 0, "populated": false, "side": "bottom", "pads": [[5.7, 5.7, 0.2, 0.2]]},
      {"kind": "ic", "ref": "U1", "name": "RP2040", "value": "RP2040", "package": "7x7 QFN", "detail": "Dual Cortex-M0+ microcontroller.", "x": 8.368, "y": 2.256, "w": 2.756, "h": 2.756},
      {"kind": "regulator", "ref": "U2", "name": "RT6150B-33GQW", "value": "RT6150B-33GQW", "package": "WDFN-10 2.5x2.5", "detail": "Regulates the board supply to 3.3 V.", "x": 3.284, "y": 1.997, "w": 1, "h": 1, "dc": {"rail": "3V3", "maxAmps": 0.8, "source": "https://www.richtek.com/content/dam/richtek/data/en/resources/product-specifications/rt61/rt6150a-rt6150b/product-data-sheets/pdf/DS6150AB-06.pdf"}},
      {"kind": "ic", "ref": "U3", "name": "W25Q16JVUXIQ", "value": "W25Q16JVUXIQ", "package": "USON_2x3mm", "detail": "External QSPI firmware flash.", "x": 6.445, "y": 4.739, "w": 1.181, "h": 0.787},
      {"kind": "crystal", "ref": "X1", "name": "12MHz", "value": "12MHz", "package": "Xtal, SMT, 3.2x2.5mm, 30ppm, 50R, Fundamental, 10p load, 12MHz", "detail": "Main clock reference.", "x": 12.476, "y": 4.088, "w": 1.25, "h": 0.9},
    ]
  },
  "raspberry-pi-pico-2-w": {
    source: pico2wSchematic,
    layout: pico2wDatasheet + "#page=21",
    parts: [
      pico2wComponent("C1", "47 µF", "M2012", "Buck-boost input decoupling.", [6.52, 7, 1.201, 1.99]),
      pico2wComponent("C2", "47 µF", "M2012", "Buck-boost output decoupling.", [13.451, 7.549, 1.235, 1.99]),
      pico2wComponent("C4", "100 nF", "M0603", "RP2350 I/O supply bypass capacitor.", [19.868, 14.686, 0.309, 0.618]),
      pico2wComponent("C5", "100 nF", "M0603", "RP2350 I/O supply bypass capacitor.", [24.054, 14.583, 0.309, 0.618]),
      pico2wComponent("C6", "100 nF", "M0603", "RP2350 I/O supply bypass capacitor.", [19.971, 5.593, 0.275, 0.583]),
      pico2wComponent("C7", "100 nF", "M0603", "RP2350 I/O supply bypass capacitor.", [22.99, 5.49, 0.275, 0.583]),
      pico2wComponent("C8", "100 nF", "M0603", "RP2350 I/O supply bypass capacitor.", [27.211, 11.907, 0.48, 0.515]),
      pico2wComponent("C9", "4.7 µF", "M1005", "RP2350 core supply decoupling.", [27.931, 10.569, 0.995, 0.515]),
      pico2wComponent("C10", "100 nF", "M0603", "RP2350 USB and flash I/O supply bypass capacitor.", [18.358, 10.843, 0.515, 0.515]),
      pico2wComponent("C11", "100 nF", "M0603", "RP2350 core supply decoupling.", [22.064, 14.583, 0.309, 0.618]),
      pico2wComponent("C12", "100 nF", "M0603", "RP2350 core supply decoupling.", [22.338, 5.49, 0.309, 0.583]),
      pico2wComponent("C13", "4.7 µF", "M1005", "ADC supply filter capacitor.", [17.672, 4.804, 0.995, 0.515]),
      pico2wComponent("C14", "100 nF", "M0603", "RP2350 I/O supply bypass capacitor.", [26.25, 5.593, 0.309, 0.583]),
      pico2wComponent("C15", "100 nF", "M0603", "Flash supply decoupling.", [15.235, 11.152, 0.583, 0.275]),
      pico2wComponent("C16", "15 pF", "M0603", "Main crystal load capacitor.", [28.686, 12.456, 0.549, 0.275]),
      pico2wComponent("C17", "15 pF", "M0603", "Main crystal load capacitor.", [30.23, 12.456, 0.549, 0.275]),
      pico2wComponent("C18", "4.7 µF", "M1005", "Flash supply decoupling.", [18.564, 14.309, 0.515, 0.995]),
      pico2wComponent("C19", "4.7 µF", "M1005", "RP2350 core regulator output decoupling.", [17.431, 7.995, 0.48, 0.995]),
      pico2wComponent("C20", "100 nF", "M0603", "Buck-boost input decoupling.", [11.701, 10.397, 0.583, 0.275]),
      pico2wComponent("C21", "47 µF", "M2012", "Buck-boost output decoupling.", [13.451, 3.637, 1.235, 1.99]),
      pico2wComponent("C22", "4.7 µF", "M1005", "RP2350 core regulator input decoupling.", [18.358, 7.995, 0.515, 0.995]),
      pico2wComponent("C23", "4.7 µF", "M1005", "RP2350 core regulator analog supply decoupling.", [17.672, 6.108, 0.995, 0.515]),
      pico2wComponent("C24", "4.7 µF", "M1005", "Wireless supply input decoupling.", [35.137, 12.73, 0.515, 0.995]),
      pico2wComponent("C25", "1 µF", "M0603", "Wireless LDO input bypass capacitor.", [38.877, 6.966, 0.309, 0.583]),
      pico2wComponent("C26", "4.7 µF", "M1005", "Wireless switching regulator output decoupling.", [35.172, 14.549, 0.48, 0.995]),
      pico2wComponent("C27", "1 µF", "M0603", "Wireless 3.3 V regulator output decoupling.", [39.804, 7.858, 0.309, 0.583]),
      pico2wComponent("C28", "1 µF", "M0603", "Bluetooth power amplifier supply decoupling.", [40.353, 10.123, 0.309, 0.618]),
      pico2wComponent("C29", "4.7 µF", "M1005", "Wireless 3.3 V regulator output decoupling.", [34.074, 10.877, 0.995, 0.515]),
      pico2wComponent("C30", "2.2 µF", "M1005", "Wireless low-noise LDO output decoupling.", [39.838, 12.525, 0.515, 0.995]),
      pico2wComponent("C31", "2.2 µF", "M1005", "Wireless core LDO output decoupling.", [33.627, 11.804, 0.995, 0.515]),
      pico2wComponent("C32", "100 nF", "M0603", "Wireless low-noise supply bypass capacitor.", [37.814, 7.206, 0.583, 0.275]),
      pico2wComponent("C33", "1 µF", "M0603", "Wireless low-noise supply bypass capacitor.", [39.838, 11.221, 0.618, 0.275]),
      pico2wComponent("C34", "100 nF", "M0603", "Wireless core supply bypass capacitor.", [38.431, 13.931, 0.583, 0.275]),
      pico2wComponent("C35", "100 nF", "M0603", "Wireless I/O supply bypass capacitor.", [35.172, 10.225, 0.583, 0.275]),
      pico2wComponent("C36", "NF", "M0603", "Unfitted antenna-side RF shunt capacitor footprint.", [46.649, 17.5, 0, 0], { populated: false }),
      pico2wComponent("C37", "NF", "M0603", "Unfitted radio-side RF shunt capacitor footprint.", [41.828, 9.059, 0, 0], { populated: false }),
      pico2wComponent("C38", "10 pF", "M0603", "Couples the external LNA path to the RF feed.", [40.868, 8.99, 0.275, 0.583]),
      pico2wComponent("C39", "10 pF", "M0603", "Series RF coupling capacitor.", [39.907, 8.853, 0.583, 0.275]),
      pico2wComponent("C40", "18 pF", "M0603", "Radio crystal load capacitor.", [37.951, 5.833, 0.275, 0.583]),
      pico2wComponent("C41", "18 pF", "M0603", "Radio crystal load capacitor.", [34.588, 5.387, 0.583, 0.275]),
      pico2wComponent("C100", "0.36 pF", "Package not specified in source", "Antenna feed capacitance.", [46.77, 8.75, 0.515, 0.995]),
      pico2wComponent("C101", "0.3 pF", "Package not specified in source", "Antenna feed capacitance.", [46.77, 11.255, 0.515, 0.995]),
      pico2wComponent("C102", "0.2 pF", "Package not specified in source", "Antenna ground branch capacitance.", [49.961, 11.255, 0.515, 0.995]),
      pico2wComponent("C103", "0.2 pF", "Package not specified in source", "Antenna ground branch capacitance.", [49.961, 8.75, 0.515, 0.995]),
      pico2wComponent("D1", "PMEG6010ELR", "Package not specified in source", "USB supply isolation diode.", [4.907, 4.049, 2.814, 1.99]),
      pico2wComponent("D2", "Green", "Package not specified in source", "Driven by WL_GPIO0 on the CYW43439.", [4.392, 15.407, 0.789, 1.578], { kind: "led", name: "Green user LED", pin: "WL_GPIO0" }),
      pico2wComponent("FB1", "BLM18AG601SN1", "M1608", "Ferrite bead filters the radio supply (600 Ω at 100 MHz).", [33.525, 13.691, 0.789, 1.613]),
      pico2wComponent("FB2", "BLM03AG601SN1D", "M0603", "Ferrite bead filters the radio crystal supply (600 Ω at 100 MHz).", [38.946, 5.902, 0.515, 0.48]),
      pico2wComponent("FL1", "LFB212G45CG7D227", "Package not specified in source", "2.4 GHz RF band-pass filter.", [40.868, 12.765, 1.373, 2.127]),
      pico2wComponent("J1", "690-005-298-486", "Micro-B USB receptacle", "Connects native USB data and board power.", [-1.304, 6.725, 5.902, 7.515], { kind: "usb", name: "Micro-B USB (native)" }),
      pico2wComponent("L1", "1 µH", "Package not specified in source", "Buck-boost energy storage inductor.", [9.265, 3.363, 2.471, 1.99], { kind: "inductor" }),
      pico2wComponent("L2", "3.3 µH", "Package not specified in source", "RP2350 core regulator inductor.", [15.201, 7.48, 1.613, 2.025], { kind: "inductor" }),
      pico2wComponent("L3", "2.2 µH", "M1608", "Wireless switching regulator inductor.", [36.441, 14.824, 1.613, 0.789], { kind: "inductor" }),
      pico2wComponent("L4", "4.7 nH", "M0603", "RF inductor in the external LNA path.", [39.907, 9.402, 0.583, 0.275], { kind: "inductor", name: "LQP03HQ4N7H02D" }),
      pico2wComponent("Q1", "DMG1012T", "Package not specified in source", "ADC power-off isolation MOSFET.", [21.446, 3.123, 1.029, 1.784], { kind: "ic" }),
      pico2wComponent("R1", "10 kΩ", "M0603", "VBUS detection divider.", [24.637, 4.049, 0.583, 0.309]),
      pico2wComponent("R2", "100 kΩ", "M0603", "Buck-boost enable pull-up.", [7.034, 3.26, 0.549, 0.275]),
      pico2wComponent("R3", "470 Ω", "M0603", "User LED current limiting.", [6.863, 13.417, 0.309, 0.583]),
      pico2wComponent("R5", "20 kΩ", "M0603", "VSYS sense divider.", [19.765, 3.843, 0.583, 0.309]),
      pico2wComponent("R6", "10 kΩ", "M0603", "VSYS sense divider.", [23.882, 3.706, 0.309, 0.583]),
      pico2wComponent("R7", "200 Ω", "M1005", "ADC reference filter resistor.", [15.578, 4.049, 0.48, 0.961]),
      pico2wComponent("R8", "100 kΩ", "M0603", "Power-save pull-down.", [6.108, 13.417, 0.309, 0.583]),
      pico2wComponent("R9", "1 Ω", "M0603", "ADC supply filter resistor.", [17.534, 3.912, 0.583, 0.275]),
      pico2wComponent("R10", "5.6 kΩ", "M0603", "VBUS detection divider.", [24.637, 3.466, 0.583, 0.275]),
      pico2wComponent("R11", "1 kΩ", "M0603", "BOOTSEL flash select isolation.", [15.304, 16.299, 0.583, 0.275]),
      pico2wComponent("R12", "27 Ω", "M0603", "USB D+ series termination.", [16.917, 10.74, 0.618, 0.275]),
      pico2wComponent("R13", "27 Ω", "M0603", "USB D− series termination.", [16.917, 10.157, 0.618, 0.275]),
      pico2wComponent("R14", "1 kΩ", "M0603", "Main oscillator series resistor.", [30.23, 11.77, 0.549, 0.275]),
      pico2wComponent("R17", "27 Ω", "M0603", "RP2350 core regulator analog supply filter resistor.", [16.436, 6.211, 0.583, 0.275]),
      pico2wComponent("R18", "100 Ω", "M0603", "SWDIO series resistor.", [27.314, 9.127, 0.583, 0.309]),
      pico2wComponent("R19", "100 Ω", "M0603", "SWCLK series resistor.", [27.314, 9.779, 0.583, 0.309]),
      pico2wComponent("R20", "100 kΩ", "M0603", "Buck-boost feedback divider.", [12.696, 8.853, 0.309, 0.583]),
      pico2wComponent("R21", "560 kΩ", "M0603", "Buck-boost feedback divider.", [12.696, 7.789, 0.309, 0.583]),
      pico2wComponent("R22", "470 Ω", "M0603", "Couples wireless SPI output to the shared data and IRQ line.", [33.936, 7.446, 0.309, 0.583]),
      pico2wComponent("R23", "10 kΩ", "M0603", "Links the radio IRQ signal to the shared wireless SPI data line.", [34.005, 9.162, 0.583, 0.275]),
      pico2wComponent("R24", "0 Ω", "M0603", "Jumper links the antenna feed to the RF filter.", [45.157, 17.191, 0.583, 0.309]),
      pico2wComponent("R25", "220 Ω", "M0603", "Radio oscillator series resistor.", [34.966, 6.211, 0.309, 0.583]),
      pico2wComponent("R26", "22 Ω", "M0603", "Bluetooth power amplifier supply filter resistor.", [40.593, 7.686, 0.583, 0.309]),
      pico2wComponent("SW1", "TP-1221U-K9K5325", "Tactile switch", "Hold at power-up to enter the USB bootloader.", [9.814, 12.284, 4.426, 3.431], { kind: "button", name: "BOOTSEL", control: {signal: "QSPI_SS", action: "boot"} }),
      pico2wComponent("U1", "RP2350A0A2", "QFN-60", "Main microcontroller.", [19.525, 7, 7, 7], { kind: "ic", name: "RP2350A" }),
      pico2wComponent("U2", "RT6154AGQW", "Package not specified in source", "3.3 V buck-boost regulator. WL_GPIO1 selects PFM or PWM mode.", [8.922, 5.902, 3.157, 4.152], { kind: "regulator", dc: {rail: "3V3", maxAmps: 0.3, source: pico2wDatasheet + "#page=9"} }),
      pico2wComponent("U3", "W25Q32RVXHJQ", "Package not specified in source", "External 4 MiB QSPI firmware flash.", [15.201, 12.49, 2.025, 2.985], { kind: "ic" }),
      pico2wComponent("U4", "CYW43439KUBG", "Package not specified in source", "2.4 GHz Wi-Fi 4 and Bluetooth 5.2 radio. GP23 enables it, GP24 shares data and IRQ, GP25 selects it, and GP29 shares the SPI clock with VSYS sensing.", [36.304, 8.27, 2.848, 4.873], { kind: "ic", name: "CYW43439", source: pico2wDatasheet + "#page=18" }),
      pico2wComponent("X1", "ABM8-272-T3", "Package not specified in source", "12 MHz main clock reference.", [28.515, 13.348, 2.402, 3.191], { kind: "crystal", name: "12 MHz crystal" }),
      pico2wComponent("X2", "37.4 MHz", "Package not specified in source", "Radio clock reference.", [36.029, 5.559, 1.304, 1.716], { kind: "crystal", name: "37.4 MHz crystal" }),
      pico2wComponent("ANT", "2.4 GHz PCB antenna", "PCB antenna", "Abracon Niche antenna at the wireless end. The carrier-board keep-out is 14 × 9 mm.", [46.5, 10.5, 0, 0],
        { name: "Abracon Niche antenna", layoutSource: pico2wDatasheet + "#page=12" }),
      pico2wComponent("J0", "CON_PICO_40W", "Bare plated header pads", "Unpopulated header pads.", [1.37, 19.39, 0, 0],
        { kind: "connector", populated: false, approx: false }),
      pico2wComponent("J2", "NF", "Bare plated header pads", "Unpopulated SWD debug pads.", [31.2, 7.3759, 0, 0],
        { kind: "connector", name: "SWD debug header", populated: false, layoutSource: pico2wDatasheet + "#page=10",
          approx: false, pads: pico2wSwd.map(([x, y]) => [picoAt(x - 0.7874), picoAt(y - 0.7874), picoUnits(1.5748), picoUnits(1.5748)]) }),
      pico2wComponent("MH1", "Mounting hole", "PCB drill", "Grounded mounting hole at the antenna end.", [49, 16.2, 0, 0],
        { kind: "connector", populated: false, approx: false, layoutSource: pico2wDatasheet + "#page=7" }),
      pico2wComponent("MH2", "Mounting hole", "PCB drill", "Grounded mounting hole at the antenna end.", [49, 4.8, 0, 0],
        { kind: "connector", populated: false, approx: false, layoutSource: pico2wDatasheet + "#page=7" }),
      pico2wComponent("SH1", "SHJJ-031306", "Shield can", "Grounded RF shield shown with its lid removed.", [37.813, 10.500, 0, 0],
        { kind: "module", name: "RF shield", pads: [[32.598, 4.392, 10.431, 0.39], [32.598, 16.218, 10.431, 0.39], [32.598, 4.782, 0.39, 11.436], [42.639, 4.782, 0.39, 11.436]]
          .map(([x, y, w, h]) => [picoAt(x), picoAt(y), picoUnits(w), picoUnits(h)]) }),
      pico2wTestPad("TP1", 4.5, 10.5, "USB ground test pad."),
      pico2wTestPad("TP2", 1.2, 11.5, "USB D- test pad."),
      pico2wTestPad("TP3", 1.2, 9.5, "USB D+ test pad."),
      pico2wTestPad("TP4", 9.5, 13, "WL_GPIO1 power-save test pad."),
      pico2wTestPad("TP5", 12, 13, "WL_GPIO0 LED test pad."),
      pico2wTestPad("TP6", 14.5, 13, "BOOTSEL test pad."),
    ]
  },
};

export function assemblyInfo(type: string): Record<string, ComponentInfo> {
  // Electrical metadata (value, rails, controls, ratings) comes from the sourced assembly; geometry comes from the CAD file.
  return Object.fromEntries(BOARD_ASSEMBLIES[type].parts.filter(c => c.populated !== false).map(c => {
    const { x: _x, y: _y, w: _w, h: _h, rot: _r, side: _s, pads: _p, approx: _a, layoutSource: _l, source: _src, headerIndex: _hi, ...info } = c;
    return [c.ref, info];
  }));
}
export function fittedParts(type: string): Set<string> {
  return new Set(BOARD_ASSEMBLIES[type].parts.filter(c => c.populated !== false).map(c => c.ref));
}
export function sourcedComponents(type: string): BoardComponent[] {
  const a = BOARD_ASSEMBLIES[type];
  return a.parts.map(c => {
    const layoutSource = c.layoutSource ?? a.layout, approx = c.approx ?? true;
    return { ...c, source: c.source ?? a.source, layoutSource, approx,
      detail: approx ? `${c.detail} position approximate; from ${layoutSource} component layout` : c.detail };
  });
}

/** Resolve printed GPIO names without changing any saved pin identifier. */
export function boardSignalPin(def: PartDef, signal: string): PinDef | undefined {
  const normal = (s: string) => s.replace(/^(GPIO|GP|IO)(?=\d)/, "");
  return def.pins.find(p => normal(p.label ?? p.id) === normal(signal));
}

export function boardRailPins(def: PartDef, rail: string): PinDef[] {
  return def.pins.filter(p => rail === "3V3" ? /^(3V3|3\.3|3V3\(OUT\))$/.test(p.label ?? p.id)
    : /^(5V|5V0|VBUS)$/.test(p.label ?? p.id));
}

/** GPIO LEDs follow logic; addressable LEDs indicate the data pin, not decoded RGB colour. */
export function boardLedState(def: PartDef, component: BoardComponent,
  level: (pin: string) => 0 | 1 | null, voltage: (pin: string) => number | null): boolean | null {
  if (component.power) {
    const values = boardRailPins(def, component.power).map(p => voltage(p.id));
    if (values.some(v => v != null && v > 0)) return true;
    return values.every(v => v === 0) ? false : null;
  }
  const pin = component.pin && boardSignalPin(def, component.pin);
  if (!pin) return null;
  const value = level(pin.id);
  return value == null ? null : value === (component.activeLow ? 0 : 1);
}

/** The temporary contacts close to ground; they never enter the saved circuit document. */
export function boardButtonContacts(def: PartDef, refs: Iterable<string>): [string, string][] {
  const ground = def.pins.find(p => p.power === 0);
  if (!ground) return [];
  return [...refs].flatMap(ref => {
    const control = def.style?.components?.find(c => c.ref === ref)?.control;
    const pin = control && boardSignalPin(def, control.signal);
    return pin ? [[pin.id, ground.id] as [string, string]] : [];
  });
}

/** Sourced power diagnostics over the existing DC rail branches. No internal load is invented. */
export function boardDCReport(def: PartDef, branchCurrent: (pin: string) => number | null | undefined,
  voltage: (pin: string) => number | null) {
  return (def.style?.components ?? []).filter(c => c.dc).map(c => {
    const pins = boardRailPins(def, c.dc!.rail), values = pins.map(p => voltage(p.id));
    const known = values.filter((v): v is number => v !== null);
    const currents = pins.map(p => branchCurrent(p.id)).filter((i): i is number => i != null);
    return { ref: c.ref, voltage: known.length ? Math.min(...known) : null,
      modelledAmps: c.kind === "regulator" && currents.length ? currents.reduce((sum, i) => sum + Math.max(0, -i), 0) : null,
      ...c.dc! };
  });
}

/** Reset defaults are chip specifications; only fitted external resistors receive numeric pulls. */
export function addBoardPinDetails(def: PartDef): void {
  const family = def.type.includes("s3-") ? "esp32-s3" : def.type.includes("c3-") ? "esp32-c3"
    : def.type.includes("c6-") ? "esp32-c6" : def.type.includes("s2-") ? "esp32-s2" : "esp32";
  const defaults: Record<string, Record<string, "up" | "down" | "floating">> = {
    "esp32-s3": { "0": "up", "3": "floating", "45": "down", "46": "down" },
    "esp32-c3": { "2": "floating", "8": "floating", "9": "up" },
    "esp32-c6": { "4": "floating", "5": "floating", "8": "floating", "9": "up", "15": "floating" },
    "esp32-s2": { "0": "up", "45": "down", "46": "down" },
    esp32: { "0": "up", "2": "down", "5": "up", "12": "down", "15": "up" }
  };
  const source = family === "esp32-c6" ? "https://documentation.espressif.com/esp32-c6_datasheet_en.pdf"
    : `https://www.espressif.com/sites/default/files/documentation/${family}_datasheet_en.pdf`;
  const pull = (label: string, ref: string, ohms: number, detail: string) => {
    const pin = boardSignalPin(def, label);
    if (pin) { pin.detail = detail; pin.source = BOARD_ASSEMBLIES[def.type].source;
      pin.pull = { ohms, to: 1, ref, source: pin.source }; }
  };
  if (def.type.startsWith("esp32-")) {
    for (const [gpio, direction] of Object.entries(defaults[family])) {
      const pin = boardSignalPin(def, gpio);
      if (pin) { pin.detail = direction === "floating" ? "Strapping pin; floating at reset."
        : direction === "up" ? "Strapping pin; internal pull-up at reset." : "Strapping pin; internal pull-down at reset.";
        pin.source = source; }
    }
    pull(def.type === "esp32-devkitc-v4" ? "EN" : "RST", def.type === "esp32-s2-saola-1" ? "R36" : def.type === "esp32-devkitc-v4" ? "R11" : "R5", 10000, "Reset/enable: fitted 10K pull-up to 3.3 V.");
    if (family === "esp32-c3") pull("8", "R20", 10000, "Strapping pin; fitted R20 10K pull-up to 3.3 V.");
    if (family === "esp32-c6") pull("8", "R6", 10000, "Strapping pin; fitted R6 10K pull-up to 3.3 V.");
    if (family === "esp32-s2") pull("18", "R42", 10000, "RGB data: fitted R42 10K pull-up to 3.3 V.");
  } else if (def.type === "stm32-blue-pill") {
    pull("RESET", "R2", 10000, "Reset: fitted R2 10K pull-up to 3.3 V; C2 1uF to ground.");
    const usb = boardSignalPin(def, "A12");
    if (usb) { usb.detail = "USB D+: R10 4.7K pull-up to 5 V in the published open schematic; clones differ."; usb.source = BOARD_ASSEMBLIES[def.type].source; }
  } else if (def.type === "raspberry-pi-pico") {
    for (const [label, detail] of [["3V3_EN", "Regulator enable: fitted R2 100K pull-up to VSYS."], ["RUN", "Reset: internal approximately 50K pull-up to 3.3 V."]]) {
      const pin = boardSignalPin(def, label);
      if (pin) { pin.detail = detail; pin.source = BOARD_ASSEMBLIES[def.type].source; }
    }
  }
}

// Raspberry Pi Pico: pins 1-20 down one side, 21-40 up the other (pin 40 opposite pin 1).
const PICO_A = ["GP0", "GP1", "GND", "GP2", "GP3", "GP4", "GP5", "GND", "GP6", "GP7", "GP8", "GP9", "GND", "GP10", "GP11", "GP12", "GP13", "GND", "GP14", "GP15"];
const PICO_B = ["GP16", "GP17", "GND", "GP18", "GP19", "GP20", "GP21", "GND", "GP22", "RUN", "GP26", "GP27", "AGND", "GP28", "ADC_VREF", "3V3(OUT)", "3V3_EN", "GND", "VSYS", "VBUS"];
const picoPins = [...row(PICO_A, 1.37 / 2.54 - 0.5, 19.39 / 2.54 - 0.5, (n, i) => `P${i + 1}`), ...row([...PICO_B].reverse(), 1.37 / 2.54 - 0.5, 1.61 / 2.54 - 0.5, (n, i) => `P${40 - i}`)];
export const raspberryPico: PartDef & { style: BoardStyle } = {
  type: "raspberry-pi-pico", name: "Raspberry Pi Pico", category: "boards", role: "board", w: 51 / 2.54, h: 21 / 2.54, pins: picoPins,
  groups: [gnds(picoPins)],
  style: {
    color: "#1f7a3e", finish: "matte",
    // The main header edges are castellated; shallow polygonal scallops show those cutouts.
    outline: [
      [51 / 2.54 - 0.5, -0.5],
      ...Array.from({ length: 20 }, (_, i): [number, number][] => {
        const x = 1.37 / 2.54 - 0.5 + 19 - i;
        return [[x + 0.18, -0.5], [x, -0.32], [x - 0.18, -0.5]];
      }).flat(),
      [-0.5, -0.5], [-0.5, 21 / 2.54 - 0.5],
      ...Array.from({ length: 20 }, (_, i): [number, number][] => {
        const x = 1.37 / 2.54 - 0.5 + i;
        return [[x - 0.18, 21 / 2.54 - 0.5], [x, 21 / 2.54 - 0.68], [x + 0.18, 21 / 2.54 - 0.5]];
      }).flat(),
      [51 / 2.54 - 0.5, 21 / 2.54 - 0.5], [51 / 2.54 - 0.5, -0.5]
    ],
    holes: [[2 / 2.54 - 0.5, 4.8 / 2.54 - 0.5, 1.05 / 2.54], [49 / 2.54 - 0.5, 4.8 / 2.54 - 0.5, 1.05 / 2.54],
      [2 / 2.54 - 0.5, 16.2 / 2.54 - 0.5, 1.05 / 2.54], [49 / 2.54 - 0.5, 16.2 / 2.54 - 0.5, 1.05 / 2.54]],
    silk: [{ x: 11.9, y: 5.8, text: "Raspberry Pi Pico ©2020", size: 0.24 }],
    headers: [],
    components: sourcedComponents("raspberry-pi-pico")
  },
  mcu: "RP2040, dual Cortex-M0+, 133 MHz", run: "Pinout and wiring only. The RP2040 is not emulated yet.", licence: "Unrestricted use, copying, modification and distribution for any purpose, with or without fee (LICENSE.txt in the official design archive)",
  source: { label: "Raspberry Pi Pico datasheet", url: "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf" },
  docs: [{ label: "Datasheet with schematic (PDF)", url: "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf" }, { label: "Pinout (PDF)", url: "https://datasheets.raspberrypi.com/pico/Pico-R3-A4-Pinout.pdf" }, { label: "Design files (ZIP)", url: "https://datasheets.raspberrypi.com/pico/RPi-Pico-R3-PUBLIC-20200119.zip" }],
  note: "Pin numbers follow the Raspberry Pi Pico datasheet. The on-board LED is on GP25 (not on a header). Drawing positions are approximate."
};


const pico2wGpioFunctions: Record<number, string> = {
  0: "SPI0 RX, UART0 TX, I2C0 SDA, PWM0 A, QMI CS1n, USB OVCUR DET",
  1: "SPI0 CSn, UART0 RX, I2C0 SCL, PWM0 B, TRACECLK, USB VBUS DET",
  2: "SPI0 SCK, UART0 CTS, I2C1 SDA, PWM1 A, TRACEDATA0, USB VBUS EN, UART0 TX",
  3: "SPI0 TX, UART0 RTS, I2C1 SCL, PWM1 B, TRACEDATA1, USB OVCUR DET, UART0 RX",
  4: "SPI0 RX, UART1 TX, I2C0 SDA, PWM2 A, TRACEDATA2, USB VBUS DET",
  5: "SPI0 CSn, UART1 RX, I2C0 SCL, PWM2 B, TRACEDATA3, USB VBUS EN",
  6: "SPI0 SCK, UART1 CTS, I2C1 SDA, PWM3 A, USB OVCUR DET, UART1 TX",
  7: "SPI0 TX, UART1 RTS, I2C1 SCL, PWM3 B, USB VBUS DET, UART1 RX",
  8: "SPI1 RX, UART1 TX, I2C0 SDA, PWM4 A, QMI CS1n, USB VBUS EN",
  9: "SPI1 CSn, UART1 RX, I2C0 SCL, PWM4 B, USB OVCUR DET",
  10: "SPI1 SCK, UART1 CTS, I2C1 SDA, PWM5 A, USB VBUS DET, UART1 TX",
  11: "SPI1 TX, UART1 RTS, I2C1 SCL, PWM5 B, USB VBUS EN, UART1 RX",
  12: "HSTX, SPI1 RX, UART0 TX, I2C0 SDA, PWM6 A, CLOCK GPIN0, USB OVCUR DET",
  13: "HSTX, SPI1 CSn, UART0 RX, I2C0 SCL, PWM6 B, CLOCK GPOUT0, USB VBUS DET",
  14: "HSTX, SPI1 SCK, UART0 CTS, I2C1 SDA, PWM7 A, CLOCK GPIN1, USB VBUS EN, UART0 TX",
  15: "HSTX, SPI1 TX, UART0 RTS, I2C1 SCL, PWM7 B, CLOCK GPOUT1, USB OVCUR DET, UART0 RX",
  16: "HSTX, SPI0 RX, UART0 TX, I2C0 SDA, PWM0 A, USB VBUS DET",
  17: "HSTX, SPI0 CSn, UART0 RX, I2C0 SCL, PWM0 B, USB VBUS EN",
  18: "HSTX, SPI0 SCK, UART0 CTS, I2C1 SDA, PWM1 A, USB OVCUR DET, UART0 TX",
  19: "HSTX, SPI0 TX, UART0 RTS, I2C1 SCL, PWM1 B, QMI CS1n, USB VBUS DET, UART0 RX",
  20: "SPI0 RX, UART1 TX, I2C0 SDA, PWM2 A, CLOCK GPIN0, USB VBUS EN",
  21: "SPI0 CSn, UART1 RX, I2C0 SCL, PWM2 B, CLOCK GPOUT0, USB OVCUR DET",
  22: "SPI0 SCK, UART1 CTS, I2C1 SDA, PWM3 A, CLOCK GPIN1, USB VBUS DET, UART1 TX",
  26: "SPI1 SCK, UART1 CTS, I2C1 SDA, PWM5 A, USB VBUS EN, UART1 TX, ADC0",
  27: "SPI1 TX, UART1 RTS, I2C1 SCL, PWM5 B, USB OVCUR DET, UART1 RX, ADC1",
  28: "SPI1 RX, UART0 TX, I2C0 SDA, PWM6 A, USB VBUS DET, ADC2",
};

const pico2wPowerPins: Record<string, Pick<PinDef, "kind" | "detail">> = {
  "GND": { kind: "ground", detail: "Digital ground." },
  "AGND": { kind: "ground", detail: "Analog ground reference for the ADC." },
  "RUN": { kind: "input", detail: "Active-low RP2350 reset with an internal pull-up of about 50 kΩ to 3.3 V." },
  "ADC_VREF": { kind: "input", detail: "ADC supply and reference from the filtered 3.3 V rail. Supports an external reference." },
  "3V3(OUT)": { kind: "power", detail: "Regulated 3.3 V output. Keep external load below 300 mA. Available current depends on VSYS and board load." },
  "3V3_EN": { kind: "input", detail: "Buck-boost enable. R2 pulls it to VSYS through 100 kΩ. Pull low to disable the regulator." },
  "VSYS": { kind: "power", detail: "Main system supply input, 1.8–5.5 V." },
  "VBUS": { kind: "power", detail: "Micro-USB bus voltage, nominally 5 V (±10%). D1 feeds VSYS from VBUS." },
};

const pico2wPins: PinDef[] = [...PICO_A, ...PICO_B].map((label, i) => {
  const firstRow = i < 20, number = String(i + 1);
  const pin = { id: `P${number}`, number, label, x: picoAt(1.37) + (firstRow ? i : 39 - i), y: picoAt(firstRow ? 19.39 : 1.61) };
  if (label.startsWith("GP")) return { ...pin, kind: "bidirectional",
    detail: `${pico2wGpioFunctions[Number(label.slice(2))]}, SIO, PIO0, PIO1, PIO2`, source: rp2350Datasheet + "#page=18" };
  return { ...pin, ...pico2wPowerPins[label], power: powerOf(label) === 0 ? 0 : undefined, source: pico2wDatasheet + "#page=9" };
});
const pico2wDebugPins: { label: string; kind: PinDef["kind"]; detail: string }[] = [
  { label: "SWCLK", kind: "input", detail: "Serial Wire Debug clock. Internal 60 kΩ pull-up and R19 in series." },
  { label: "GND", kind: "ground", detail: "Debug ground reference." },
  { label: "SWDIO", kind: "bidirectional", detail: "Serial Wire Debug data. Internal 60 kΩ pull-up and R18 in series." },
];
pico2wPins.push(...pico2wDebugPins.map((pin, i): PinDef => {
  const [x, y] = pico2wSwd[i], id = `J2.${i + 1}`;
  return { ...pin, id, number: id, x: picoAt(x), y: picoAt(y), power: powerOf(pin.label), source: pico2wDatasheet + "#page=19" };
}));

const pico2wWidth = picoUnits(51), pico2wHeight = picoUnits(21);
const pico2wCastellations = (y: number, direction: 1 | -1): [number, number][] =>
  Array.from({ length: 20 }, (_, i) => Array.from({ length: 9 }, (_, step): [number, number] => {
    const angle = Math.PI * step / 8;
    return [picoAt(1.37) + (direction === 1 ? 19 - i : i) + direction * picoUnits(0.5) * Math.cos(angle),
      y + direction * picoUnits(0.5) * Math.sin(angle)];
  })).flat();

export const raspberryPico2W: PartDef & { style: BoardStyle } = {
  type: "raspberry-pi-pico-2-w", name: "Raspberry Pi Pico 2 W", category: "boards", role: "board",
  w: pico2wWidth, h: pico2wHeight, pins: pico2wPins, groups: [gnds(pico2wPins)],
  style: {
    color: "#1f7a3e", finish: "matte",
    outline: [[pico2wWidth - 0.5, -0.5], ...pico2wCastellations(-0.5, 1), [-0.5, -0.5],
      [-0.5, pico2wHeight - 0.5], ...pico2wCastellations(pico2wHeight - 0.5, -1),
      [pico2wWidth - 0.5, pico2wHeight - 0.5]],
    holes: [2, 49].flatMap(x => [4.8, 16.2].map((y): [number, number, number] => [picoAt(x), picoAt(y), picoUnits(1.05)])),
    headers: [],
    components: sourcedComponents("raspberry-pi-pico-2-w"),
  },
  mcu: "RP2350A · Cortex-M33 / Hazard3 · 150 MHz",
  simulation: "pinout only", run: "Pinout only. The RP2350 is not emulated.",
  licence: "Open hardware design. The Abracon Niche antenna requires a separate licence.",
  source: { label: "Raspberry Pi Pico 2 W datasheet", url: pico2wDatasheet },
  docs: [
    { label: "Board datasheet (PDF)", url: pico2wDatasheet },
    { label: "Schematic (PDF)", url: pico2wSchematic },
    { label: "Pinout diagram", url: "https://www.raspberrypi.com/documentation/microcontrollers/images/pico2w-pinout.svg" },
    { label: "Documentation", url: "https://www.raspberrypi.com/documentation/microcontrollers/pico-series.html#wireless-raspberry-pi-pico-2-boards" },
    { label: "RP2350 datasheet (PDF)", url: rp2350Datasheet },
    { label: "RP2350 GPIO ratings (PDF)", url: rp2350Datasheet + "#page=1337" },
    { label: "Pico SDK examples", url: "https://github.com/raspberrypi/pico-examples" },
  ],
  note: "Component positions and drawn sizes are approximate. GPIO logic is 3.3 V with 2, 4, 8 or 12 mA drive settings and a 100 mA combined limit in each direction. GP0–GP22 tolerate up to 5.5 V when powered at 3.3 V. GP26–GP28 inputs are limited to IOVDD + 0.3 V, with an ADC range from ground to ADC_VREF.",
};

// STM32F103C8T6 "Blue Pill": two 20-pin headers numbered from the same end (stm32-base.org).
const BP_1 = ["VBAT", "C13", "C14", "C15", "A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "B0", "B1", "B10", "B11", "RESET", "3V3", "GND", "GND"];
const BP_2 = ["3V3", "GND", "5V", "B9", "B8", "B7", "B6", "B5", "B4", "B3", "A15", "A12", "A11", "A10", "A9", "A8", "B15", "B14", "B13", "B12"];
const bpPins = [...row(BP_1, 1, 1, (n, i) => `H1_${i + 1}`), ...row(BP_2, 1, 7, (n, i) => `H2_${i + 1}`)];
export const bluePill: PartDef & { style: BoardStyle } = {
  type: "stm32-blue-pill", name: "STM32F103C8T6 Blue Pill", category: "boards", role: "board", w: 22, h: 8, pins: bpPins,
  groups: [gnds(bpPins), supplies(bpPins, "3V3")],
  style: {
    color: "#1d4fd8", finish: "glossy", outline: rectangularOutline(22, 8), holes: [],
    silk: [{ x: 14.3, y: 5.7, text: "BOOT0", size: 0.3 }], headers: [[0.5, 0.5, 20, 1], [0.5, 6.5, 20, 1]],
    components: sourcedComponents("stm32-blue-pill")
  },
  mcu: "STM32F103C8, Cortex-M3, 72 MHz", run: "Pinout and wiring only. The STM32 is not emulated yet.", licence: "Community clone design with no published licence; pinout reference from STM32-base",
  source: { label: "STM32-base: Blue Pill", url: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill" },
  docs: [{ label: "Board reference", url: "https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill" }],
  note: "Header pins are numbered from the same end, as on STM32-base. The LED is on PC13. Clones differ; check your board."
};

// iCEBreaker v1.0e layout: PMOD connectors with FPGA package pins from icebreaker.pcf.
const PMODS: [string, number, (number | string)[]][] = [
  ["P1A", 2, [4, 2, 47, 45, "GND", "3V3", 3, 48, 46, 44, "GND", "3V3"]],
  ["P1B", 11, [43, 38, 34, 31, "GND", "3V3", 42, 36, 32, 28, "GND", "3V3"]],
  ["P2", 20, [27, 25, 21, 19, "GND", "3V3", 26, 23, 20, 18, "GND", "3V3"]]
];
const iceboxPins: PinDef[] = [];
for (const [name, x0, map] of PMODS) map.forEach((v, i) => {
  const n = i + 1, label = typeof v === "number" ? `${name}.${n} · pin ${v}` : v;
  iceboxPins.push({ id: `${name}_${n}`, label, x: x0 + (i % 6), y: i < 6 ? 12 : 13, power: typeof v === "string" ? powerOf(v) : undefined, fpga: typeof v === "number" ? String(v) : undefined });
});
export const iceBreaker: PartDef & { style: BoardStyle } = {
  type: "icebreaker", name: "iCEBreaker v1.0e layout (iCE40UP5K)", category: "boards", role: "board", ...pcbSize(icePcb), pins: pcbPins(iceboxPins, icePcb),
  groups: [gnds(iceboxPins), iceboxPins.filter((p) => p.label === "3V3").map((p) => p.id)],
  style: pcbStyle(icePcb, "#592c82", {
    "U6": { kind: "ic", name: "iCE40UP5K-SG48", detail: "Implements user logic in the Lattice UltraPlus FPGA." },
    "U4": { kind: "ic", name: "FT2232H", detail: "Provides FPGA programming and a USB UART interface." },
    "U1": { kind: "ic", name: "93C46B", detail: "Stores the FT2232H USB configuration in serial EEPROM." },
    "U5": { kind: "ic", name: "W25Q128JV-DTR", detail: "Stores FPGA configuration and user data in 16 MB of QSPI flash." },
    "U7": { kind: "oscillator", name: "12 MHz oscillator", detail: "Supplies the shared FT2232H and FPGA reference clock." },
    "U2": { kind: "regulator", name: "3.3 V LDO regulator", detail: "Supplies the FPGA IO, flash and peripheral power rail." },
    "U3": { kind: "regulator", name: "1.2 V LDO regulator", detail: "Supplies the FPGA core power rail." },
    "SW1": { kind: "button", name: "User button", detail: "Provides an active-low user input on FPGA pin 10." },
    "D1": { kind: "led", name: "Green power LED", detail: "Indicates that the power rail is powered." },
    "D3": { kind: "led", name: "Blue CDONE LED", detail: "Indicates successful FPGA configuration." },
    "D4": { kind: "led", name: "Green user LED", detail: "Provides an active-low indicator on FPGA pin 37." },
    "D5": { kind: "led", name: "Red user LED", detail: "Provides an active-low indicator on FPGA pin 11." },
    "SW2": { kind: "button", name: "Break-off button 1", detail: "Provides a user input on the detachable PMOD section." },
    "SW3": { kind: "button", name: "Break-off button 2", detail: "Provides a second user input on the detachable PMOD section." },
    "SW4": { kind: "button", name: "Break-off button 3", detail: "Provides a third user input on the detachable PMOD section." },
    "D7": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.8 · pin 23" },
    "D6": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.1 · pin 27" },
    "D8": { kind: "led", name: "Red break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.7 · pin 26" },
    "D10": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.2 · pin 25" },
    "D9": { kind: "led", name: "Green break-off LED", detail: "Provides a user indicator on the detachable PMOD section.", pin: "P2.3 · pin 21" }
  }),
  mcu: "Lattice iCE40UP5K FPGA, 12 MHz clock", run: "Pinout and wiring only. The iCE40 FPGA pins are not simulated in the circuit.", licence: "CC BY-SA 4.0 (KiCad title block)",
  source: { label: "iCEBreaker repository", url: "https://github.com/icebreaker-fpga/icebreaker" },
  docs: [{ label: "Official PCB design files", url: icePcb.source.url }, { label: "Schematic v1.0e (PDF)", url: "https://github.com/icebreaker-fpga/icebreaker/blob/master/hardware/v1.0e/icebreaker-sch.pdf" }, { label: "Pin constraints (icebreaker.pcf)", url: "https://github.com/icebreaker-fpga/icebreaker-verilog-examples/blob/main/icebreaker/icebreaker.pcf" }],
  note: "Drawn from the published v1.0e PCB (internal title block V1.0d), with Micro-B USB and the detachable PMOD section. Pin IDs and FPGA mappings are retained."
};

// Header names and order are transcribed from each linked esp-dev-kits guide.
// Viewed with the antenna at the left: pin 1 is at the left of both rows,
// except DevKitM's single perimeter-numbered table (P18 faces P17).
const S3_J1 = ["3V3", "3V3", "RST", "4", "5", "6", "7", "15", "16", "17", "18", "8", "3", "46", "9", "10", "11", "12", "13", "14", "5V", "G"];
const S3_J3 = ["G", "TX", "RX", "1", "2", "42", "41", "40", "39", "38", "37", "36", "35", "0", "45", "48", "47", "21", "20", "19", "G", "G"];
const C3_J1 = ["GND", "3V3", "3V3", "IO2", "IO3", "GND", "RST", "GND", "IO0", "IO1", "IO10", "GND", "5V", "5V", "GND"];
const C3_J3 = ["GND", "TX", "RX", "GND", "IO9", "IO8", "GND", "IO7", "IO6", "IO5", "IO4", "GND", "IO18", "IO19", "GND"];
const C6_J1 = ["3V3", "RST", "4", "5", "6", "7", "0", "1", "8", "10", "11", "2", "3", "5V", "G", "NC"];
const C6_J3 = ["G", "TX", "RX", "15", "23", "22", "21", "20", "19", "18", "9", "G", "13", "12", "G", "NC"];
const M_PINS = ["GND", "3V3", "I36", "I37", "I38", "I39", "RST", "I34", "I35", "IO32", "IO33", "IO25", "IO26", "IO27", "IO14", "5V", "GND",
  "IO12", "IO13", "IO15", "IO2", "IO0", "IO4", "IO9", "IO10", "IO5", "IO18", "IO23", "IO19", "IO22", "IO21", "RXD0", "TXD0", "GND"];
const S2_J2 = ["3V3", "IO0", "IO1", "IO2", "IO3", "IO4", "IO5", "IO6", "IO7", "IO8", "IO9", "IO10", "IO11", "IO12", "IO13", "IO14", "IO15", "IO16", "IO17", "5V0", "GND"];
// The guide has a numbering typo at IO34/IO33 (16/17/17); these are
// consecutive physical contacts 15/16/17 in the linked schematic and J3 signal order.
const S2_J3 = ["GND", "RST", "IO46", "IO45", "IO44", "IO43", "IO42", "IO41", "IO40", "IO39", "IO38", "IO37", "IO36", "IO35", "IO34", "IO33", "IO26", "IO21", "IO20", "IO19", "IO18"];
const espPins = (a: string[], b: string[], gap: number, first = "J1"): PinDef[] => [
  ...row(a, 0, gap, (_, i) => `${first}_${i + 1}`), ...row(b, 0, 0, (_, i) => `J3_${i + 1}`)
];
// Guide tables use signal names; the PCB prints GPIO numbers and UART abbreviations.
const espMarking = (signal: string): string => signal.replace(/^IO?(\d+)$/, "$1").replace(/^([RT])XD0$/, "$1X").replace(/^5V0$/, "5V");
const printedPins = (pins: PinDef[]): PinDef[] => pins.map((p) => ({ ...p, label: espMarking(p.label!) }));
const guideRoot = "https://docs.espressif.com/projects/esp-dev-kits/en/latest/";
const espDocs = (guide: string, schematic: string, dimensions: string) => [
  { label: "Official user guide", url: guideRoot + guide }, { label: "Schematic (PDF)", url: "https://dl.espressif.com/dl/schematics/" + schematic },
  { label: "Dimensions / PCB layout (PDF)", url: "https://dl.espressif.com/dl/schematics/" + dimensions }
];
const pinoutOnly = "Pinout and wiring only. This chip is not emulated.";
const espLicence = "Espressif reference design; no explicit hardware licence stated in the user guide.";
export const espCadLicence = "Espressif reference design package (schematic, PADS layout, Gerber, BOM); no licence file is included in the package.";
// Bodies use the published component-layout regions; header/pin geometry is unchanged.
const espStyle = (type: string, w: number, gap: number, count: number): BoardStyle => ({
  color: "#202326", finish: "matte", outline: rectangularOutline(w, gap + 1), holes: [],
  headers: [[-0.5, -0.5, count, 1], [-0.5, gap - 0.5, count, 1]],
  silk: [{ x: w / 2, y: gap / 2, text: type, size: 0.28 }],
  components: sourcedComponents(type)
});
const s3Guide = "esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html";
const s3Pins = espPins(S3_J1, S3_J3, 9);
export const esp32S3DevKitC1: PartDef & { style: BoardStyle } = {
  type: "esp32-s3-devkitc-1", name: "ESP32-S3-DevKitC-1 v1.1", role: "board", category: "boards", ...pcbSize(s3Pcb), pins: pcbPins(s3Pins, s3Pcb),
  groups: [gnds(s3Pins), supplies(s3Pins, "3V3")], style: pcbStyle(s3Pcb, "#202326", assemblyInfo("esp32-s3-devkitc-1"), fittedParts("esp32-s3-devkitc-1")),
  mcu: "ESP32-S3, dual Xtensa LX7, up to 240 MHz", run: pinoutOnly, licence: espCadLicence,
  source: { label: "Espressif user guide v1.1", url: guideRoot + s3Guide },
  docs: espDocs(s3Guide, "SCH_ESP32-S3-DevKitC-1_V1.1_20220413.pdf", "esp_idf/DXF_ESP32-S3-DevKitC-1_V1.1_20220429.pdf"),
  note: "J1/J3 start at the antenna end; 0.9 in row spacing. v1.1 RGB LED is on GPIO38. GPIO35/36/37 are reserved on octal-memory variants. PCB geometry, every component and its designator position come from Espressif's PADS layout (reference design, PCB V1.1)."
};
const c3Guide = "esp32c3/esp32-c3-devkitm-1/user_guide.html";
const c3Pins = printedPins(espPins(C3_J1, C3_J3, 9));
export const esp32C3DevKitM1: PartDef & { style: BoardStyle } = {
  type: "esp32-c3-devkitm-1", name: "ESP32-C3-DevKitM-1", role: "board", category: "boards", w: 38.91 / 2.54, h: 10, pins: c3Pins,
  groups: [gnds(c3Pins), supplies(c3Pins, "3V3"), supplies(c3Pins, "5V")], style: espStyle("esp32-c3-devkitm-1", 38.91 / 2.54, 9, 15),
  mcu: "ESP32-C3, RISC-V, up to 160 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide", url: guideRoot + c3Guide },
  docs: espDocs(c3Guide, "SCH_ESP32-C3-DEVKITM-1_V1_20200915A.pdf", "DIMENSION_ESP32-C3-DEVKITM-1_V1_20200915AA.pdf"),
  note: "J3 is above J1 with antenna left; numbered from the antenna end, 0.9 in row spacing. Numeric markings denote GPIOs (guide IO0-IO10, IO18/IO19); TX=GPIO21, RX=GPIO20. RGB LED on GPIO8; GPIO2/8/9 are strapping pins. Component positions are approximate."
};
const c6Guide = "esp32c6/esp32-c6-devkitc-1/user_guide.html";
const c6Pins = espPins(C6_J1, C6_J3, 9);
export const esp32C6DevKitC1: PartDef & { style: BoardStyle } = {
  type: "esp32-c6-devkitc-1", name: "ESP32-C6-DevKitC-1 v1.2", role: "board", category: "boards", w: 51.8 / 2.54, h: 10, pins: c6Pins,
  groups: [gnds(c6Pins)], style: { ...espStyle("esp32-c6-devkitc-1", 51.8 / 2.54, 9, 16), outline: roundedOutline(51.8 / 2.54, 10, 0.2) },
  mcu: "ESP32-C6, RISC-V, up to 160 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide v1.2", url: guideRoot + c6Guide },
  docs: espDocs(c6Guide, "esp32-c6-devkitc-1-schematics_v1.2.pdf", "esp32-c6-devkitc-1-dimensions_v1.2.pdf"),
  note: "J1/J3 numbered from the antenna end; 0.9 in row spacing. Both pin 16 contacts are NC and are not connected. RGB LED on GPIO8. J5 is drawn with its factory shunt fitted. Component positions are approximate."
};
const mGuide = "esp32/esp32-devkitm-1/user_guide.html";
const mPins = printedPins([...row(M_PINS.slice(0, 17), 0, 9, (_, i) => `P${i + 1}`), ...row(M_PINS.slice(17).reverse(), 0, 0, (_, i) => `P${34 - i}`)])
  .map((p) => ({ ...p, label: p.id === "P32" ? "TX" : p.id === "P33" ? "RX" : p.label }));
export const esp32DevKitM1: PartDef & { style: BoardStyle } = {
  type: "esp32-devkitm-1", name: "ESP32-DevKitM-1", role: "board", category: "boards", w: 43.81 / 2.54, h: 10, pins: mPins,
  groups: [gnds(mPins)], style: espStyle("esp32-devkitm-1", 43.81 / 2.54, 9, 17),
  mcu: "ESP32, Xtensa LX6, up to 240 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide", url: guideRoot + mGuide },
  docs: espDocs(mGuide, "SCH_ESP32-DEVKITM-1_V1_20200910A.pdf", "PCB_ESP32-DevKitM-1_V1_20200910AE.pdf"),
  note: "P1-P34 follow the guide's perimeter numbering; P34 faces P1 in the upper row with antenna left. 0.9 in row spacing. Numeric markings denote GPIOs (guide IO<n>, or I34-I39 for input-only pins). PCB UART markings differ from guide signals: P32 prints TX, guide RXD0=GPIO3; P33 prints RX, guide TXD0=GPIO1. Early boards have a single-core module. Component positions are approximate."
};
const s2Guide = "esp32s2/esp32-s2-saola-1/user_guide_v1.2.html";
const s2Pins = printedPins(espPins(S2_J2, S2_J3, 10, "J2").map((p) => p.label === "5V0" ? { ...p, power: 1 as const } : p))
  .map((p) => ({ ...p, label: p.id === "J3_5" ? "RX" : p.id === "J3_6" ? "TX" : p.label }));
export const esp32S2Saola1: PartDef & { style: BoardStyle } = {
  type: "esp32-s2-saola-1", name: "ESP32-S2-Saola-1 v1.2", role: "board", category: "boards", w: 53.9 / 2.54, h: 27.9 / 2.54, pins: s2Pins,
  groups: [gnds(s2Pins)], style: { ...espStyle("esp32-s2-saola-1", 53.9 / 2.54, 10, 21), outline: rectangularOutline(53.9 / 2.54, 27.9 / 2.54) },
  mcu: "ESP32-S2, Xtensa LX7, up to 240 MHz", run: pinoutOnly, licence: espLicence,
  source: { label: "Espressif user guide v1.2", url: guideRoot + s2Guide },
  docs: espDocs(s2Guide, "ESP32-S2-SAOLA-1_V1.1_schematics.pdf", "ESP32-S2-Saola-1_V1.2_Dimensions.pdf"),
  note: "J3 is above J2 with antenna left; numbered from the antenna end, 1.0 in row spacing. Numeric markings denote GPIOs (guide IO<n>); RX=GPIO44 (IO44), TX=GPIO43 (IO43), 5V=guide 5V0. J3 contacts follow table signal order, correcting the numbering typo against the linked schematic: IO34=15, IO33=16, IO26=17. RGB LED on GPIO18. Component positions are approximate."
};

for (const def of [raspberryPico, bluePill, esp32S3DevKitC1, esp32C3DevKitM1, esp32C6DevKitC1, esp32DevKitM1, esp32S2Saola1]) addBoardPinDetails(def);

export const EXTRA_BOARDS = [arduinoNano, arduinoMega, raspberryPico, raspberryPico2W, bluePill, iceBreaker,
  esp32S3DevKitC1, esp32C3DevKitM1, esp32C6DevKitC1, esp32DevKitM1, esp32S2Saola1];
