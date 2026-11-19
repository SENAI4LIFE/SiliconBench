import { Engine } from "./engine.ts";
import type { Command, Reply } from "./protocol.ts";
import { MAX_RUN } from "../core/docs.ts";

export interface Runner {
  send(cmd: Command): void;
  stop(): void;
  engine(): Engine | null;
}

export function createRunner(post: (r: Reply) => void, interval = 16): Runner {
  let engine: Engine | null = null;
  let last = 0, nextFrame = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let workTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let runGeneration = 0;
  let working = false, draining = false;
  let queue: Command[] = [];
  const cancelRun = () => { runGeneration++; working = false; if (workTimer) clearTimeout(workTimer); workTimer = null; queue = queue.filter(c => c.type !== "run"); };
  const clearSession = () => { generation++; cancelRun(); queue = []; if (timer) clearTimeout(timer); timer = null; engine = null; };
  const drain = () => {
    if (draining) return;
    draining = true;
    try { while (!working && engine && queue.length) send(queue.shift()!); }
    finally { draining = false; }
  };
  const schedule = () => { if (timer) clearTimeout(timer); const now = performance.now(); if (nextFrame <= now) nextFrame += (Math.floor((now - nextFrame) / interval) + 1) * interval; timer = setTimeout(tick, Math.max(0, nextFrame - now)); };
  const catchUp = () => {
    const now = performance.now();
    engine!.advance(now - last);
    last = now;
  };
  const tick = () => {
    timer = null;
    if (!engine) return;
    catchUp();
    post({ type: "frame", frame: engine.frame() });
    schedule();
  };
  const send = (cmd: Command) => {
    try {
      if (cmd.type === "init") {
        clearSession();
        engine = new Engine(cmd.board, cmd.project);
        last = performance.now(); nextFrame = last + interval;
        post({ type: "ready", info: engine.info, frame: engine.frame(true) });
        schedule();
        return;
      }
      if (!engine) throw new Error("Engine not initialised");
      const cancels = cmd.type === "reset" || (cmd.type === "running" || cmd.type === "power") && !cmd.value;
      if (working && !cancels) { queue.push(cmd); return; }
      if (cmd.type === "run" && (!Number.isSafeInteger(cmd.cycles) || cmd.cycles < 0 || cmd.cycles > MAX_RUN)) throw new Error(`Run must be a finite whole number of cycles from 0 to ${MAX_RUN}`);
      if (cmd.type !== "run" && !working && !draining) catchUp();
      switch (cmd.type) {
        case "input": if (cmd.force) engine.forceInput(cmd.id, cmd.index, cmd.value); else engine.setInput(cmd.id, cmd.index, cmd.value); break;
        case "running": if (!cmd.value) cancelRun(); engine.running = cmd.value; break;
        case "speed": engine.speed = cmd.value > 0 ? cmd.value : 1; break;
        case "power": if (!cmd.value) cancelRun(); engine.setPower(cmd.value); break;
        case "trace": engine.tracing = cmd.value; engine.resetTrace(); break;
        case "reset": cancelRun(); engine.reset(); break;
        case "external": engine.setExternal(cmd.levels); break;
        case "watch": engine.watch = cmd.pins.filter((p) => typeof p === "string").slice(0, 512); break;
        case "run": {
          const current = engine, session = generation, job = runGeneration;
          if (current.cycles + cmd.cycles > current.cycleLimit) throw new Error(`The run needs more than ${current.cycleLimit} clock cycles`);
          working = true;
          let left = cmd.cycles;
          const chunk = () => {
            workTimer = null;
            if (session !== generation || job !== runGeneration || engine !== current) return;
            try {
              const n = Math.min(left, 4096);
              current.run(n); left -= n;
              post({ type: "frame", frame: current.frame() });
              if (session !== generation || job !== runGeneration || engine !== current) return;
              if (left) workTimer = setTimeout(chunk, 0);
              else { working = false; last = performance.now(); drain(); if (!working) schedule(); }
            } catch (e) { working = false; last = performance.now(); post({ type: "error", message: e instanceof Error ? e.message : String(e) }); drain(); if (!working) schedule(); }
          };
          if (timer) clearTimeout(timer); timer = null;
          chunk();
          return;
        }
        case "frame": break;
        default: throw new Error(`Unknown command ${(cmd as { type: string }).type}`);
      }
      post({ type: "frame", frame: engine.frame(cmd.type === "frame" || cmd.type === "reset"), ...(cmd.type === "frame" && cmd.seq !== undefined ? { ack: cmd.seq } : {}) });
      drain();
      if (engine && !timer && !working) { last = performance.now(); schedule(); }
    } catch (e) {
      post({ type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };
  return { send, stop: clearSession, engine: () => engine };
}
