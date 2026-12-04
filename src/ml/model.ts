/** Dense int8 classifier. Quantization follows the TensorFlow Lite int8 specification: symmetric per-tensor weights, int32 bias at input × weight scale, activations with zero point −128. Requantization uses a 16-bit multiplier and a right shift. */

export interface ModelLayer { weights: number[][]; bias: number[]; activation: "relu" | "linear" }
export interface ModelClass { label: string; pin?: string }
export interface EmbeddedModel {
  format: "siliconbench-model";
  version: 1;
  name: string;
  inputs: { pin: string; label?: string }[];
  layers: ModelLayer[];
  classes: ModelClass[];
  busyPin?: string;
  calibration?: number[][];
}

export interface QuantLayer { inputs: number; outputs: number; weights: Int8Array; bias: Int32Array; scale: number; multiplier: number; shift: number; relu: boolean; outScale: number }
export interface QuantModel { model: EmbeddedModel; inputScale: number; layers: QuantLayer[]; calibration: number[][]; agreement: number }

export const ADC_VREF = 5;
/** ADCH with ADLAR = floor(V · 1024 / VREF) >> 2 (ATmega328P §24.9). */
export const INPUT_SCALE = ADC_VREF / 256;
export const MODEL_LIMITS = { inputs: 6, width: 128, layers: 6, classes: 16, label: 24, calibration: 20000, work: 2e8 };
const ANALOG = /^A[0-5]$/;
const DIGITAL = /^(D([2-9]|1[0-3])|A[0-5])$/;

export function validateModel(raw: unknown): EmbeddedModel {
  const m = raw as EmbeddedModel, fail = (msg: string): never => { throw new Error(`Model: ${msg}`); };
  if (!m || typeof m !== "object" || m.format !== "siliconbench-model" || m.version !== 1) fail("format must be siliconbench-model version 1");
  if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 60) fail("name must be 1 to 60 characters");
  if (!Array.isArray(m.inputs) || !m.inputs.length || m.inputs.length > MODEL_LIMITS.inputs) fail(`1 to ${MODEL_LIMITS.inputs} inputs`);
  const used = new Set<string>();
  const claim = (pin: unknown, what: string, pattern: RegExp) => {
    if (typeof pin !== "string" || !pattern.test(pin)) fail(`${what} pin ${String(pin)} is not available`);
    if (used.has(pin as string)) fail(`pin ${pin} is used twice`);
    used.add(pin as string);
  };
  m.inputs.forEach((i, k) => claim(i?.pin, `input ${k + 1}`, ANALOG));
  if (!Array.isArray(m.layers) || !m.layers.length || m.layers.length > MODEL_LIMITS.layers) fail(`1 to ${MODEL_LIMITS.layers} layers`);
  let width = m.inputs.length;
  m.layers.forEach((l, k) => {
    const last = k === m.layers.length - 1;
    if (!l || !Array.isArray(l.weights) || !l.weights.length || l.weights.length > MODEL_LIMITS.width) fail(`layer ${k + 1} needs 1 to ${MODEL_LIMITS.width} outputs`);
    if (!Array.isArray(l.bias) || l.bias.length !== l.weights.length) fail(`layer ${k + 1} bias length must match its outputs`);
    if (l.weights.some(r => !Array.isArray(r) || r.length !== width)) fail(`layer ${k + 1} rows need ${width} weights`);
    if ([...l.weights.flat(), ...l.bias].some(v => typeof v !== "number" || !Number.isFinite(v))) fail(`layer ${k + 1} has a non-numeric value`);
    if (l.activation !== (last ? "linear" : "relu")) fail(last ? "the output layer must be linear" : `hidden layer ${k + 1} must use relu`);
    width = l.weights.length;
  });
  if (!Array.isArray(m.classes) || m.classes.length !== width || width < 2 || width > MODEL_LIMITS.classes) fail(`classes must list one entry per output (2 to ${MODEL_LIMITS.classes})`);
  m.classes.forEach((c, k) => {
    if (!c || typeof c.label !== "string" || !/^[\x20-\x7e]{1,24}$/.test(c.label)) fail(`class ${k + 1} label must be 1 to ${MODEL_LIMITS.label} printable ASCII characters`);
    if (c.pin !== undefined) claim(c.pin, `class ${c.label}`, DIGITAL);
  });
  if (m.busyPin !== undefined) claim(m.busyPin, "busy", DIGITAL);
  if (m.calibration !== undefined) {
    if (!Array.isArray(m.calibration) || !m.calibration.length || m.calibration.length > MODEL_LIMITS.calibration) fail(`calibration needs 1 to ${MODEL_LIMITS.calibration} samples`);
    if (m.calibration.some(s => !Array.isArray(s) || s.length !== m.inputs.length || s.some(v => typeof v !== "number" || !(v >= 0 && v <= ADC_VREF)))) fail(`each calibration sample needs ${m.inputs.length} voltages from 0 to ${ADC_VREF} V`);
  }
  const macs = m.layers.reduce((s, l) => s + l.weights.length * l.weights[0].length, 0);
  if (macs * (m.calibration?.length ?? DEFAULT_SAMPLES) > MODEL_LIMITS.work) fail("model size times calibration samples exceeds the compile budget; use fewer samples");
  return m;
}

export function floatForward(model: EmbeddedModel, volts: number[]): number[][] {
  const out: number[][] = [];
  let x = volts;
  for (const l of model.layers) {
    x = l.weights.map((row, j) => { const s = row.reduce((a, w, i) => a + w * x[i], l.bias[j]); return l.activation === "relu" ? Math.max(0, s) : s; });
    out.push(x);
  }
  return out;
}

export const argmax = (v: ArrayLike<number>) => { let best = 0; for (let i = 1; i < v.length; i++) if (v[i] > v[best]) best = i; return best; };

/** ADC reading of a voltage on AVcc = VREF, as the ADLAR high byte. */
export function adcByte(volts: number): number {
  return Math.min(1023, Math.max(0, Math.floor(volts / ADC_VREF * 1024))) >> 2;
}

const DEFAULT_SAMPLES = 2048;
function defaultCalibration(inputs: number): number[][] {
  let seed = 0x2545f491;
  const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) / (1 << 24); };
  return Array.from({ length: DEFAULT_SAMPLES }, () => Array.from({ length: inputs }, () => next() * ADC_VREF));
}

/** M ≈ multiplier · 2^−shift with 2^15 ≤ multiplier < 2^16. */
export function fixedPoint(real: number): { multiplier: number; shift: number } {
  let e = Math.floor(Math.log2(real)), multiplier = Math.round(real * 2 ** (15 - e));
  if (multiplier === 65536) { multiplier = 32768; e++; }
  return { multiplier, shift: 15 - e };
}

export function quantize(raw: unknown): QuantModel {
  const model = validateModel(raw), calibration = model.calibration ?? defaultCalibration(model.inputs.length);
  const peaks = model.layers.map(() => 0), expected: number[] = [];
  for (const s of calibration) {
    const f = floatForward(model, s);
    f.forEach((a, k) => { for (const v of a) if (v > peaks[k]) peaks[k] = v; });
    expected.push(argmax(f.at(-1)!));
  }
  const layers: QuantLayer[] = [];
  let inScale = INPUT_SCALE;
  model.layers.forEach((l, k) => {
    const maxW = Math.max(...l.weights.flat().map(Math.abs)), wScale = maxW > 0 ? maxW / 127 : 1, scale = inScale * wScale;
    if (!(scale >= 1e-30) || !Number.isFinite(scale)) throw new Error(`Model: layer ${k + 1} weights are too small to quantise`);
    const weights = Int8Array.from(l.weights.flat(), w => Math.max(-127, Math.min(127, Math.round(w / wScale))));
    const bias = new Int32Array(l.bias.length), inputs = l.weights[0].length;
    l.bias.forEach((b, j) => {
      const q = Math.round(b / scale);
      let reach = Math.abs(q);
      for (let i = 0; i < inputs; i++) reach += 255 * Math.abs(weights[j * inputs + i]);
      if (!(reach < 2 ** 31)) throw new Error(`Model: layer ${k + 1} output ${j + 1} can overflow the int32 accumulator; its bias is too large for the weight scale`);
      bias[j] = q;
    });
    const relu = l.activation === "relu";
    let outScale = scale, multiplier = 0, shift = 0;
    if (relu) {
      const peak = peaks[k];
      outScale = peak > 0 ? peak / 255 : 1 / 255;
      ({ multiplier, shift } = fixedPoint(scale / outScale));
      if (shift < 1 || shift > 47) throw new Error(`Model: layer ${k + 1} output range cannot be represented; rescale its weights`);
    }
    layers.push({ inputs, outputs: l.weights.length, weights, bias, scale, multiplier, shift, relu, outScale });
    inScale = outScale;
  });
  const q: QuantModel = { model, inputScale: INPUT_SCALE, layers, calibration, agreement: 0 };
  const same = calibration.filter((s, i) => expected[i] === quantForward(q, s.map(adcByte)).label).length;
  q.agreement = same / calibration.length;
  return q;
}

export interface QuantResult { activations: Uint8Array[]; scores: Int32Array; label: number }

/** Integer reference of the generated firmware, bit for bit. */
export function quantForward(q: QuantModel, inputBytes: ArrayLike<number>): QuantResult {
  let x = Uint8Array.from(inputBytes);
  const activations: Uint8Array[] = [x];
  let scores = new Int32Array(0);
  for (const l of q.layers) {
    const acc = new Int32Array(l.outputs);
    for (let j = 0; j < l.outputs; j++) {
      let s = l.bias[j];
      for (let i = 0; i < l.inputs; i++) s = (s + l.weights[j * l.inputs + i] * x[i]) | 0;
      acc[j] = s;
    }
    if (!l.relu) { scores = acc; break; }
    x = Uint8Array.from(acc, a => a <= 0 ? 0 : Math.min(255, Math.floor((a * l.multiplier + 2 ** (l.shift - 1)) / 2 ** l.shift)));
    activations.push(x);
  }
  return { activations, scores, label: argmax(scores) };
}
