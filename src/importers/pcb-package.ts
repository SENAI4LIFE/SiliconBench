import { BOARD_FORMAT } from "../core/board.ts";
import { checkPcbText, assertPcb } from "../core/pcb.ts";
import { pcbToBoard } from "../core/pcb-package.ts";
import type {
  Importer
}
from "./types.ts";
export const pcbPackageImporter:Importer = {
  id:"pcb-package",label:"SiliconBench PCB board package",extensions:[".board.json"],status:"ready",notes:"Reopen a downloaded PCB board package.",
  async import(file){
    const text=new TextDecoder().decode(file.data);
    checkPcbText(text);
    const raw=JSON.parse(text);
    if(raw?.def?.format!==BOARD_FORMAT||!raw.pcbDocument)throw Error("Invalid PCB board package");
    const board=pcbToBoard(assertPcb(raw.pcbDocument));
    if(typeof raw.def.id==="string"&&/^imported-[a-z0-9-]{1,72}$/.test(raw.def.id))board.def.id=raw.def.id;
    return {
      kind:"board-package",board
    };
  }
};
