import { partDef, runsFirmware } from "./catalog.ts";
import { pinKey, readCircuit, type CircuitDoc } from "./model.ts";
import { buildNets } from "./nets.ts";
import { CircuitRuntime } from "./runtime.ts";

/** Ordered steps run against a fresh copy of the circuit for each case. Times are simulated milliseconds. */
export type CircuitStep =
  | { set: string; prop: string; value: string }
  | { press: string; pressed: boolean }
  | { slide: string; position: 0 | 1 }
  | { serial: string; text: string }
  | { run: number }
  | { waitSerial: string; line?: string; contains?: string; timeout: number }
  | { expect: string; level?: 0 | 1; volts?: number; tolerance?: number }
  | { led: string; lit: boolean };
export interface CircuitCase { name: string; steps: CircuitStep[] }
export interface CircuitTestSuite { format: "siliconbench-circuit-test"; version: 1; name: string; cases: CircuitCase[] }
export interface CircuitCaseResult { suite: string; scenario: string; status: "passed" | "failed" | "error"; ms: number; wallMs: number; steps: number; detail?: string; serial: Record<string, string> }

export const CIRCUIT_TEST_LIMITS = { cases: 200, steps: 500, caseMs: 60_000, totalMs: 600_000, text: 4096, tail: 2000 };

const isName = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 64;

export function validateCircuitTests(raw: unknown): CircuitTestSuite {
  const s = raw as CircuitTestSuite, fail = (m: string): never => { throw new Error(`Circuit tests: ${m}`); };
  if (!s || s.format !== "siliconbench-circuit-test" || s.version !== 1) fail("format must be siliconbench-circuit-test version 1");
  if (!isName(s.name)) fail("name must be 1 to 64 characters");
  if (!Array.isArray(s.cases) || !s.cases.length || s.cases.length > CIRCUIT_TEST_LIMITS.cases) fail(`1 to ${CIRCUIT_TEST_LIMITS.cases} cases`);
  for (const c of s.cases) {
    if (!c || !isName(c.name) || !Array.isArray(c.steps) || !c.steps.length || c.steps.length > CIRCUIT_TEST_LIMITS.steps) fail(`each case needs a name and 1 to ${CIRCUIT_TEST_LIMITS.steps} steps`);
    let ms = 0;
    c.steps.forEach((step, i) => {
      const x = step as Record<string, unknown>, at = `${c.name} step ${i + 1}`, keys = Object.keys(x ?? {});
      const has = (k: string, ...extra: string[]) => k in x && keys.every(key => key === k || extra.includes(key));
      const ok =
        has("set", "prop", "value") ? isName(x.set) && isName(x.prop) && typeof x.value === "string" && x.value.length <= 24 :
        has("press", "pressed") ? isName(x.press) && typeof x.pressed === "boolean" :
        has("slide", "position") ? isName(x.slide) && (x.position === 0 || x.position === 1) :
        has("serial", "text") ? isName(x.serial) && typeof x.text === "string" && x.text.length <= CIRCUIT_TEST_LIMITS.text :
        has("run") ? Number.isInteger(x.run) && (x.run as number) >= 1 && (ms += x.run as number) > 0 :
        has("waitSerial", "line", "contains", "timeout") ? isName(x.waitSerial) && (typeof x.line === "string") !== (typeof x.contains === "string") && String(x.line ?? x.contains).length <= 256 && Number.isInteger(x.timeout) && (x.timeout as number) >= 1 && (ms += x.timeout as number) > 0 :
        has("expect", "level", "volts", "tolerance") ? typeof x.expect === "string" && /^[^:]{1,64}:[^:]{1,32}$/.test(x.expect) && ((x.level === 0 || x.level === 1) !== (typeof x.volts === "number" && Number.isFinite(x.volts))) && (x.tolerance === undefined || (typeof x.tolerance === "number" && x.tolerance >= 0 && x.tolerance <= 5 && typeof x.volts === "number")) :
        has("led", "lit") ? isName(x.led) && typeof x.lit === "boolean" : false;
      if (!ok) fail(`${at} is not a valid step`);
    });
    if (ms > CIRCUIT_TEST_LIMITS.caseMs) fail(`${c.name} exceeds ${CIRCUIT_TEST_LIMITS.caseMs} ms of simulated time`);
  }
  return s;
}

class StepFailure extends Error { }

/** Runs each case on a fresh runtime. A failed step ends its case; problems with the circuit or a step's target are errors. */
export function runCircuitTests(source: CircuitDoc, suite: CircuitTestSuite): CircuitCaseResult[] {
  validateCircuitTests(suite);
  const results: CircuitCaseResult[] = [];
  let total = 0;
  for (const c of suite.cases) {
    const began = performance.now(), doc = readCircuit(JSON.parse(JSON.stringify(source))), runtime = new CircuitRuntime(), cursor = new Map<string, number>(), seen = new Map<string, string>();
    let nets = buildNets(doc), ms = 0, done = 0;
    runtime.configure(doc); runtime.update({ powered: true, running: true, testing: false, pins: {} });
    const mcus = () => new Map(runtime.packet().mcus);
    const advance = (n: number) => {
      if ((total += n) > CIRCUIT_TEST_LIMITS.totalMs) throw new Error(`The suite exceeds ${CIRCUIT_TEST_LIMITS.totalMs} ms of simulated time`);
      for (let i = 0; i < n; i++) runtime.advance(1, 1e9);
      ms += n;
    };
    const part = (id: string) => { const p = doc.parts.find(x => x.id === id), d = p && partDef(p.type, doc.customParts); if (!p || !d) throw new Error(`Unknown part ${id}`); return { p, d }; };
    const mcu = (id: string) => {
      if (!runsFirmware(part(id).d.role) || !doc.firmware?.[id]) throw new Error(`${id} is not an emulated board with firmware`);
      const m = mcus().get(id);
      if (m?.error) throw new Error(`${id} firmware did not load: ${m.error}`);
      return m!;
    };
    /** Complete lines written since the case started, consumed up to and including a match. */
    const lines = (id: string) => {
      const m = mcu(id), offset = m.serialOffset ?? 0, end = offset + m.serial.length, from = Math.max(cursor.get(id) ?? 0, offset);
      const text = m.serial.slice(from - offset), out: { text: string; end: number }[] = [];
      let start = 0;
      for (let i = 0; i < text.length; i++) if (text[i] === "\n") { out.push({ text: text.slice(start, i).replace(/\r$/, ""), end: from + i + 1 }); start = i + 1; }
      seen.set(id, m.serial.slice(-CIRCUIT_TEST_LIMITS.tail));
      return { out, end };
    };
    const reconfigure = () => { runtime.configure(doc); nets = buildNets(doc); };
    let status: CircuitCaseResult["status"] = "passed", detail: string | undefined;
    try {
      for (const step of c.steps) {
        const x = step as unknown as Record<string, unknown>;
        if ("set" in step) {
          const { p, d } = part(step.set), def = d.props?.[step.prop];
          if (!def) throw new Error(`${step.set} has no property ${step.prop}`);
          if (def.kind === "select" && !def.options!.includes(step.value)) throw new Error(`Invalid value for ${step.prop}`);
          (p.props ??= {})[step.prop] = step.value; reconfigure();
        } else if ("press" in step) {
          const { p, d } = part(step.press); if (d.role !== "button") throw new Error(`${step.press} is not a push button`);
          p.pressed = step.pressed; reconfigure();
        } else if ("slide" in step) {
          const { p, d } = part(step.slide); if (d.role !== "switch") throw new Error(`${step.slide} is not a slide switch`);
          p.pos = step.position; reconfigure();
        } else if ("serial" in step) { mcu(step.serial); runtime.serial(step.serial, new TextEncoder().encode(step.text)); }
        else if ("run" in step) advance(step.run);
        else if ("waitSerial" in step) {
          const want = step.line ?? step.contains!, exact = step.line !== undefined, stop = ms + step.timeout;
          let hit = false;
          for (;;) {
            const { out } = lines(step.waitSerial), match = out.find(l => exact ? l.text === want : l.text.includes(want));
            if (match) { cursor.set(step.waitSerial, match.end); hit = true; break; }
            if (ms >= stop) break;
            advance(1);
          }
          if (!hit) throw new StepFailure(`${step.waitSerial}: no line ${exact ? "equal to" : "containing"} "${want}" within ${step.timeout} ms`);
        } else if ("expect" in step) {
          const [id, name] = step.expect.split(":"), { d } = part(id), pin = d.pins.find(q => q.id === name || q.label === name);
          if (!pin) throw new Error(`Unknown pin ${step.expect}`);
          const packet = runtime.packet(), net = nets.net(pinKey(id, pin.id)), level = new Map(packet.levels).get(net) ?? null, volts = new Map(packet.voltages).get(net) ?? null;
          if (step.level !== undefined && level !== step.level) throw new StepFailure(`${step.expect} is ${level ?? "undriven"}, expected ${step.level}`);
          if (step.volts !== undefined && (volts === null || Math.abs(volts - step.volts) > (step.tolerance ?? 0.05))) throw new StepFailure(`${step.expect} is ${volts === null ? "undriven" : `${volts.toFixed(3)} V`}, expected ${step.volts} ± ${step.tolerance ?? 0.05} V`);
        } else if ("led" in step) {
          const { d } = part(step.led); if (d.role !== "led") throw new Error(`${step.led} is not an LED`);
          const lit = new Map(runtime.packet().leds).get(step.led) ?? null;
          if (lit !== step.lit) throw new StepFailure(`${step.led} is ${lit === null ? "unpowered" : lit ? "lit" : "dark"}, expected ${step.lit ? "lit" : "dark"}`);
        } else throw new Error(`Unknown step ${Object.keys(x).join(",")}`);
        done++;
      }
    } catch (error) {
      status = error instanceof StepFailure ? "failed" : "error";
      detail = `Step ${done + 1} at ${ms} ms: ${error instanceof Error ? error.message : String(error)}`;
    }
    for (const [id] of mcus()) if (doc.firmware?.[id]) { try { lines(id); } catch { } }
    results.push({ suite: suite.name, scenario: c.name, status, ms, wallMs: performance.now() - began, steps: done, ...(detail ? { detail } : {}), serial: Object.fromEntries(seen) });
  }
  return results;
}
