import type { BoardDef } from "../core/board.ts";
import type { ProjectPackage } from "../core/project.ts";
import type { EngineInfo, Frame } from "./engine.ts";

export type Command =
  | { type: "init"; board: BoardDef; project: ProjectPackage }
  | { type: "input"; id: string; index: number; value: number; force?: boolean }
  | { type: "running"; value: boolean }
  | { type: "speed"; value: number }
  | { type: "power"; value: boolean }
  | { type: "trace"; value: boolean }
  | { type: "reset" }
  | { type: "external"; levels: Record<string, number | null> }
  | { type: "watch"; pins: string[] }
  | { type: "run"; cycles: number }
  | { type: "frame"; seq?: number };

export type Reply =
  | { type: "ready"; info: EngineInfo; frame: Frame }
  | { type: "frame"; frame: Frame; ack?: number }
  | { type: "error"; message: string };
