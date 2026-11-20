import { PCB_LIMITS, type PcbPoint } from "../core/pcb.ts";
export interface MacroShape {
  points:PcbPoint[];
  holes?:PcbPoint[][];
  clear:boolean
}
export function macroExpression(source:string,vars:Map<number,number>):number {
  const tokens=source.match(/\$\d+|(?:\d+(?:\.\d*)?|\.\d+)|[()+\-xX/*]/g)??[];
  if(tokens.join("")!==source.replace(/\s/g,"")||tokens.length>1024)throw Error("Invalid Gerber macro expression");
  let i=0,depth=0;
  const atom=():number=>{
    if(++depth>64)throw Error("Gerber macro expression limit exceeded");
    const t=tokens[i++];
    let value:number;
    if(t==="+")value=atom();
    else if(t==="-")value=-atom();
    else if(t==="("){
      value=sum();
      if(tokens[i++]!==")")throw Error("Invalid Gerber macro expression");
    }else if(t?.startsWith("$"))value=vars.get(+t.slice(1))??0;
    else if(t!==undefined&&/^\d|^\./.test(t))value=Number(t);
    else throw Error("Invalid Gerber macro expression");
    depth--;
    return value;
  };
  const product=():number=>{
    let v=atom();
    while(["x","X","*","/"].includes(tokens[i])){
      const op=tokens[i++],b=atom();
      v=op==="/"?v/b:v*b;
    }
    return v;
  };
  const sum=():number=>{
    let v=product();
    while(tokens[i]==="+"||tokens[i]==="-"){
      const op=tokens[i++],b=product();
      v=op==="+"?v+b:v-b;
    }
    return v;
  };
  const result=sum();
  if(i!==tokens.length||!Number.isFinite(result)||Math.abs(result)>PCB_LIMITS.coordinate*100)throw Error("Invalid Gerber macro expression");
  return result;
}
export function expandMacro(lines:string[],parameters:number[],unit:number):MacroShape[]{
  const vars=new Map(parameters.map((v,i)=>[i+1,v])),out:MacroShape[]=[];
  let points=0;
  const emit=(pts:PcbPoint[],exposure:number,angle=0,holes?:PcbPoint[][])=>{
    const a=angle*Math.PI/180,map=([x,y]:PcbPoint):PcbPoint=>[unit*(x*Math.cos(a)-y*Math.sin(a)),unit*(x*Math.sin(a)+y*Math.cos(a))];
    points+=pts.length+(holes?.reduce((n,h)=>n+h.length,0)??0);
    if(points>100_000)throw Error("Gerber macro size limit exceeded");
    out.push({
      points:pts.map(map),holes:holes?.map(h=>h.map(map)),clear:exposure===0
    });
  };
  const circle=(x:number,y:number,d:number):PcbPoint[]=>{
    if(d<0)throw Error("Invalid Gerber macro diameter");
    return Array.from({
      length:65
    },(_,i)=>[x+d/2*Math.cos(i*Math.PI/32),y+d/2*Math.sin(i*Math.PI/32)]);
  };
  for(const line of lines){
    if(/^0(?:\s|,|$)/.test(line))continue;
    const assign=line.match(/^\$(\d+)=(.*)$/);
    if(assign){
      vars.set(+assign[1],macroExpression(assign[2],vars));
      continue;
    }
    const [code,...v]=line.split(",").map(s=>macroExpression(s,vars));
    if(code===1){
      const [ex,d,x,y,rot=0]=v;
      emit(circle(x,y,d),ex,rot);
    }
    else if(code===20||code===2){
      const [ex,w,x1,y1,x2,y2,rot=0]=v,len=Math.hypot(x2-x1,y2-y1)||1,dx=-(y2-y1)/len*w/2,dy=(x2-x1)/len*w/2;
      emit([[x1+dx,y1+dy],[x2+dx,y2+dy],[x2-dx,y2-dy],[x1-dx,y1-dy]],ex,rot);
    }
    else if(code===21||code===22){
      const [ex,w,h,x,y,rot=0]=v,ox=code===22?x:x-w/2,oy=code===22?y:y-h/2;
      emit([[ox,oy],[ox+w,oy],[ox+w,oy+h],[ox,oy+h]],ex,rot);
    }
    else if(code===4){
      const [ex,n,...rest]=v;
      if(!Number.isInteger(n)||n<3||n>5000||rest.length!==2*(n+1)+1)throw Error("Invalid Gerber macro outline");
      const pts:PcbPoint[]=[];
      for(let i=0;i<=n;i++)pts.push([rest[2*i],rest[2*i+1]]);
      emit(pts,ex,rest.at(-1)!);
    }
    else if(code===5){
      const [ex,n,x,y,d,rot=0]=v;
      if(!Number.isInteger(n)||n<3||n>1024)throw Error("Invalid Gerber macro polygon");
      emit(Array.from({
        length:n
      },(_,i):PcbPoint=>[x+d/2*Math.cos(i*2*Math.PI/n),y+d/2*Math.sin(i*2*Math.PI/n)]),ex,rot);
    }
    else if(code===6){
      const [x,y,outer,thickness,gap,rings,crossWidth,crossLength,rot=0]=v;
      if(!Number.isInteger(rings)||rings<0||rings>1024)throw Error("Gerber moire size limit exceeded");
      for(let i=0;i<rings;i++){
        const d=outer-2*i*(thickness+gap);
        if(d<=0)break;
        emit(circle(x,y,d),1,rot,d>2*thickness?[circle(x,y,d-2*thickness)]:undefined);
      }
      if(crossWidth>0){
        emit([[x-crossLength/2,y-crossWidth/2],[x+crossLength/2,y-crossWidth/2],[x+crossLength/2,y+crossWidth/2],[x-crossLength/2,y+crossWidth/2]],1,rot);
        emit([[x-crossWidth/2,y-crossLength/2],[x+crossWidth/2,y-crossLength/2],[x+crossWidth/2,y+crossLength/2],[x-crossWidth/2,y+crossLength/2]],1,rot);
      }
    }
    else if(code===7){
      const [x,y,outer,inner,gap,rot=0]=v;
      if(outer<=inner||inner<gap||gap<0)throw Error("Invalid Gerber thermal");
      for(let q=0;q<4;q++){
        const a=Math.asin(gap/outer),b=Math.asin(gap/inner),pts:PcbPoint[]=[];
        for(let i=0;i<=32;i++){
          const t=a+(Math.PI/2-2*a)*i/32+q*Math.PI/2;
          pts.push([x+outer/2*Math.cos(t),y+outer/2*Math.sin(t)]);
        }
        for(let i=32;i>=0;i--){
          const t=b+(Math.PI/2-2*b)*i/32+q*Math.PI/2;
          pts.push([x+inner/2*Math.cos(t),y+inner/2*Math.sin(t)]);
        }
        emit(pts,1,rot);
      }
    }
    else throw Error(`Unsupported Gerber macro primitive ${code}`);
  }
  return out;
}
export function convexHull(points:PcbPoint[]):PcbPoint[]{
  const p=[...points].sort((a,b)=>a[0]-b[0]||a[1]-b[1]),cross=(o:PcbPoint,a:PcbPoint,b:PcbPoint)=>(a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]);
  const lo:PcbPoint[]=[],hi:PcbPoint[]=[];
  for(const q of p){
    while(lo.length>1&&cross(lo.at(-2)!,lo.at(-1)!,q)<=0)lo.pop();
    lo.push(q);
  }
  for(const q of [...p].reverse()){
    while(hi.length>1&&cross(hi.at(-2)!,hi.at(-1)!,q)<=0)hi.pop();
    hi.push(q);
  }
  lo.pop();
  hi.pop();
  return [...lo,...hi];
}
