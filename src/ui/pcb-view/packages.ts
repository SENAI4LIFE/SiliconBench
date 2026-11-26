import { pcbToBoard } from "../../core/pcb-package.ts";
import { assertPcb } from "../../core/pcb.ts";
import type {
  BoardPackage
}
from "../../core/board.ts";
export const importedPcbPackages = new Map<string,BoardPackage>();
const DB="siliconbench-imported-pcbs";
function database():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB,1);
    request.onupgradeneeded=()=>request.result.createObjectStore("boards",{
      keyPath:"def.id"
    });
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
export async function loadImportedPcbs():Promise<BoardPackage[]>{
  if(typeof indexedDB==="undefined")return [];
  const db=await database();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction("boards"),r=tx.objectStore("boards").getAll();
      r.onsuccess=()=>{
        const boards=(r.result as BoardPackage[]).flatMap(b=>{
          try{
            if(!b.pcbDocument)return [];
            assertPcb(b.pcbDocument);
            if (b.def.substrate) return [b];
            const updated = pcbToBoard(b.pcbDocument);
            updated.def.id = b.def.id;
            return [updated];
          }catch{
            return [];
          }
        });
        boards.forEach(b=>importedPcbPackages.set(b.def.id,b));
        resolve(boards);
      };
      r.onerror=()=>reject(r.error);
    });
  }finally{
    db.close();
  }
}
export async function saveImportedPcb(board:BoardPackage):Promise<void>{
  assertPcb(board.pcbDocument!);
  const db=await database();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction("boards","readwrite");
      tx.objectStore("boards").put(board);
      tx.oncomplete=()=>resolve();
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error);
    });
    importedPcbPackages.set(board.def.id,board);
  }finally{
    db.close();
  }
}
export { pcbToBoard, importedCircuitPart } from "../../core/pcb-package.ts";
