import { PCB_METADATA } from "./pcb-metadata.ts";
const loaders = {
  "arduino-nano": () => import("./pcb/arduino-nano.ts"),
  "arduino-uno-r3": () => import("./pcb/arduino-uno-r3.ts"),
  "arduino-mega-2560": () => import("./pcb/arduino-mega-2560.ts"),
  "icebreaker": () => import("./pcb/icebreaker.ts"),
  "esp32-s3-devkitc-1": () => import("./pcb/esp32-s3-devkitc-1.ts"),
  "esp32-devkitc-v4": () => import("./pcb/esp32-devkitc-v4.ts")
};
const pending = new Map<string, Promise<boolean>>();
export function loadBoardGeometry(type: string): Promise<boolean> {
  if (!Object.hasOwn(loaders, type)) return Promise.resolve(false);
  if (!pending.has(type)) pending.set(type, loaders[type as keyof typeof loaders]().then(({ pcb }) => { Object.assign(PCB_METADATA[type], pcb); return true; }).catch(error => { pending.delete(type); throw error; }));
  return pending.get(type)!;
}
