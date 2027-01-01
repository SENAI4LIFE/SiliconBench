import { avrInstruction } from "avr8js";
import { AvrUno, UNO_HZ } from "../mcu/avr.ts";
import type { McuPinState } from "../mcu/mcu.ts";
import { estimateFlash, FLASH_BYTES, generateAvr, type AvrImage } from "./avr-codegen.ts";
import { adcByte, quantForward, quantize, validateModel, type QuantModel } from "./model.ts";

export interface Measurement { inputBytes: number[]; scores: number[]; label: number; adcCycles: number; inferenceCycles: number; loopCycles: number; pins: Record<string, McuPinState | null>; printed: string }
export interface ModelReport { name: string; parameters: number; flashBytes: number; sramBytes: number; inferenceCycles: [number, number]; inferenceMicros: [number, number]; adcCycles: number; adcFirstCycles: number; loopMicros: number; agreement: number; samples: number; matches: number }

const STEP_LIMIT = 50_000_000;

function until(uno: AvrUno, word: number) {
  const cpu = uno.cpu, stop = cpu.cycles + STEP_LIMIT;
  while (cpu.pc !== word) {
    if (cpu.cycles > stop || uno.diagnostic) throw new Error(uno.diagnostic ?? "Firmware did not reach the inference marker");
    avrInstruction(cpu); cpu.tick();
  }
  return cpu.cycles;
}

/** Runs one loop iteration on the emulated ATmega328P with the given input voltages, through the pin update and the serial label. */
export function measure(image: AvrImage, q: QuantModel, volts: number[], uno = new AvrUno(image.hex)): Measurement {
  q.model.inputs.forEach((input, k) => uno.setAnalog(Number(input.pin.slice(1)), volts[k]));
  const begin = until(uno, image.loop);
  const d = uno.cpu.data, n = q.model.inputs.length, outs = q.layers.at(-1)!.outputs;
  const ready = until(uno, image.inferStart), inputBytes = [...d.slice(image.buffers.input, image.buffers.input + n)], done = until(uno, image.inferEnd);
  const scores = Array.from({ length: outs }, (_, j) => new DataView(d.buffer, d.byteOffset + image.buffers.scores + 4 * j, 4).getInt32(0, true));
  const label = uno.cpu.data[image.classRegister], sent = uno.serialOffset + uno.serial.length, end = until(uno, image.loop);
  const printed = uno.serial.slice(Math.max(0, sent - uno.serialOffset));
  const pins = Object.fromEntries(q.model.classes.flatMap(c => c.pin ? [[c.pin, uno.pin(c.pin)]] : []));
  return { inputBytes, scores, label, adcCycles: ready - begin, inferenceCycles: done - ready, loopCycles: end - begin, pins, printed };
}

/** Throws unless the firmware reproduces the integer reference (inputs, scores, class, pin and serial label) on every sample. */
export function compileModel(raw: unknown, samples = 16): { quant: QuantModel; image: AvrImage; report: ModelReport; runs: Measurement[] } {
  if (!Number.isInteger(samples) || samples < 1 || samples > 256) throw new Error("samples must be 1 to 256");
  const size = estimateFlash(validateModel(raw));
  if (size > FLASH_BYTES) throw new Error(`Model needs about ${size} bytes of flash; ${FLASH_BYTES} are available below the bootloader`);
  const quant = quantize(raw), image = generateAvr(quant), uno = new AvrUno(image.hex);
  const picks = Array.from({ length: Math.min(samples, quant.calibration.length) }, (_, i) => quant.calibration[Math.floor(i * quant.calibration.length / Math.min(samples, quant.calibration.length))]);
  until(uno, image.loop);
  const first = measure(image, quant, picks[0], uno), runs = picks.map(v => measure(image, quant, v, uno));
  const matches = runs.filter((r, i) => {
    const ref = quantForward(quant, picks[i].map(adcByte));
    return r.inputBytes.every((b, k) => b === adcByte(picks[i][k])) && ref.label === r.label && ref.scores.every((s, j) => s === r.scores[j]) &&
      r.printed === `${quant.model.classes[ref.label].label}\r\n` && quant.model.classes.every((c, j) => !c.pin || r.pins[c.pin] === (j === ref.label ? "high" : "low"));
  }).length;
  if (matches !== runs.length) throw new Error(`Firmware disagrees with the integer reference on ${runs.length - matches} of ${runs.length} samples`);
  const cycles = runs.map(r => r.inferenceCycles), lo = Math.min(...cycles), hi = Math.max(...cycles);
  const report: ModelReport = {
    name: quant.model.name, parameters: quant.layers.reduce((s, l) => s + l.weights.length + l.bias.length, 0),
    flashBytes: image.flashBytes, sramBytes: image.sramBytes, inferenceCycles: [lo, hi], inferenceMicros: [lo / UNO_HZ * 1e6, hi / UNO_HZ * 1e6],
    adcCycles: runs.at(-1)!.adcCycles, adcFirstCycles: first.adcCycles, loopMicros: runs.at(-1)!.loopCycles / UNO_HZ * 1e6, agreement: quant.agreement, samples: runs.length, matches
  };
  return { quant, image, report, runs };
}

export function formatReport(r: ModelReport): string {
  const us = (v: number) => v.toFixed(1);
  return [
    `${r.name}: ${r.parameters} parameters`,
    `Flash ${r.flashBytes} B, SRAM ${r.sramBytes} B (activations)`,
    `Inference ${r.inferenceCycles[0]}–${r.inferenceCycles[1]} cycles, ${us(r.inferenceMicros[0])}–${us(r.inferenceMicros[1])} µs at 16 MHz`,
    `ADC sampling ${r.adcCycles} cycles (first conversion after enable ${r.adcFirstCycles}), loop period ${us(r.loopMicros)} µs with serial output`,
    `int8 vs float top-1 agreement ${(r.agreement * 100).toFixed(1)} %`,
    `Firmware matches the integer reference on ${r.matches}/${r.samples} samples`
  ].join("\n");
}
