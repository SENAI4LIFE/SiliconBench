import { test } from "node:test";
import assert from "node:assert/strict";
import { bits, Capture, clip, cursorValues, gestureRange, matchSignal, mismatches, panRange, triggerValue, valueAt, wheelAction, zoomRange, type Sample, type Trigger, type Waveform } from "../../src/ui/analyser/model.ts";
import { analyserControls, analyserDetails, timeLabel } from "../../src/ui/analyser/view.ts";
import { getLang, setLang } from "../../src/ui/i18n.ts";

const signals = [{ name: "flag", width: 1 }, { name: "data", width: 8 }];
const capture = () => { const c = new Capture(signals); c.reset(0, { flag: "0", data: "3" }); return c; };
const trigger = (changes: Partial<Trigger> = {}): Trigger => ({ port: "flag", condition: "rising", value: "0", pre: 0.5, ...changes });

test("analyser normalizes vectors and validates bus trigger values without 32-bit truncation", () => {
  assert.equal(bits("1", 8), "00000001");
  assert.equal(bits("X", 4), "xxxx");
  assert.equal(bits("z1", 4), "zzz1");
  assert.equal(triggerValue("0x100000000", 40), "0000000100000000000000000000000000000000");
  assert.equal(triggerValue(" 0b11 ", 8), "00000011");
  assert.equal(triggerValue("003", 8), "00000011");
  for (const value of ["", "-1", "1.5", "0x", "0b2", "256", "1e2", "NaN"]) assert.throws(() => triggerValue(value, 8));
  assert.throws(() => bits("12", 8)); assert.throws(() => bits("111", 2));
});

test("analyser cursor lookup is right-continuous and clipping preserves the initial value", () => {
  const samples: Sample[] = [[2, "0"], [5, "1"], [5, "0"], [8, "1"]];
  assert.equal(valueAt(samples, 1), undefined); assert.equal(valueAt(samples, 5), "0");
  assert.equal(valueAt(samples, 9), "1");
  assert.deepEqual(clip(samples, 4, 7), [[4, "0"], [5, "1"], [5, "0"]]);
  assert.deepEqual(clip(samples, 0, 1), []); assert.deepEqual(clip(samples, 7, 4), []);
  const wave: Waveform = { signals: [{ name: "flag", width: 1 }], history: { flag: samples }, start: 2, end: 8 };
  assert.deepEqual(cursorValues(wave, 5), { flag: "0" });
  assert.deepEqual(cursorValues(wave, 9), { flag: undefined });
  assert.deepEqual(cursorValues(wave, 0), { flag: undefined });
});

test("analyser records decimal engine values as padded binary and freezes every port at the end of the trigger window", () => {
  const c = capture(); c.arm(trigger(), 10);
  c.ingest(12, { flag: [[4, "0"], [6, "1"], [7, "0"]], data: [[2, "5"], [6, "9"], [8, "11"]] }, { flag: "0", data: "11" });
  assert.equal(c.frozen, true); assert.equal(c.fired, 6); assert.equal(c.end, 11); assert.equal(c.start, 1);
  assert.deepEqual(c.history.flag, [[1, "0"], [6, "1"], [7, "0"]]);
  assert.deepEqual(c.history.data, [[1, "00000011"], [2, "00000101"], [6, "00001001"], [8, "00001011"]]);
  c.ingest(99, { flag: [[20, "0"]] }, { flag: "0" });
  assert.equal(c.end, 11); assert.equal(valueAt(c.history.flag, 99), "0");
});

test("analyser detects an edge crossing a frame boundary and the earliest edge in a batch", () => {
  const c = capture(); c.arm(trigger({ condition: "falling" }), 20);
  c.ingest(4, { flag: [[3, "1"]] }, { flag: "1" }); assert.equal(c.frozen, false);
  c.ingest(12, { flag: [[5, "0"], [7, "1"], [9, "0"]] }, { flag: "0" });
  assert.equal(c.fired, 5); assert.equal(c.end, 12); assert.equal(c.frozen, false);
  c.ingest(18, { flag: [[14, "1"], [16, "0"]] }, {});
  assert.equal(c.end, 15); assert.equal(c.frozen, true); assert.equal(c.fired, 5);
  assert.equal(valueAt(c.history.flag, 15), "1");
});

test("analyser equals triggers support a bus transition and an already stable matching value", () => {
  const c = capture(); c.arm(trigger({ port: "data", condition: "equals", value: "0xAA" }), 20);
  c.ingest(10, { data: [[3, "128"], [7, "170"], [9, "0"]] }, { data: "0" });
  assert.equal(c.fired, 7); assert.equal(valueAt(c.history.data, 7), "10101010");
  const stable = capture(); stable.arm(trigger({ port: "data", condition: "equals", value: "3" }), 20);
  stable.ingest(10, {}, { data: "3" }); assert.equal(stable.fired, 0);
});

test("analyser rejects invalid trigger configurations and does not arm on a bus edge", () => {
  for (const config of [trigger({ port: "missing" }), trigger({ port: "data" }), trigger({ pre: -1 }), trigger({ pre: 1.1 }), trigger({ pre: NaN }), trigger({ condition: "invalid" as Trigger["condition"] })]) {
    assert.throws(() => capture().arm(config, 10));
  }
  assert.throws(() => capture().arm(trigger(), Infinity));
  assert.throws(() => capture().arm(trigger(), 0));
});

test("analyser pre-trigger fractions retain only available history, including zero and full history", () => {
  for (const pre of [0, 0.25, 0.5, 1]) {
    const c = capture(); c.arm(trigger({ pre }), 8);
    c.ingest(20, { flag: [[10, "1"]], data: [[2, "4"], [9, "5"], [11, "6"]] }, {});
    assert.equal(c.start, 10 - pre * 8); assert.equal(c.end, 10 + (1 - pre) * 8);
    assert.equal(c.history.data[0][0], c.start); assert.equal(valueAt(c.history.data, 10), "00000101");
  }
  const c = capture(); c.arm(trigger(), 100); c.ingest(4, { flag: [[2, "1"]] }, {}); assert.equal(c.start, 0);
});

test("analyser reset removes the old time domain and frozen state can be resumed explicitly", () => {
  const c = capture(); c.ingest(20, { data: [[10, "7"]] }, {});
  c.ingest(0, { data: [[0, "9"]] }, { data: "9" });
  assert.equal(c.start, 0); assert.equal(c.end, 0); assert.deepEqual(c.history.data, [[0, "00001001"]]);
  c.frozen = true; c.reset(30, { data: "10" }); assert.equal(c.frozen, true);
  c.frozen = false; c.ingest(31, { data: [[31, "11"]] }, {}); assert.equal(c.end, 31);
});

test("analyser bounded history never claims coverage for discarded transitions", () => {
  const c = capture();
  c.ingest(25000, { flag: Array.from({ length: 25000 }, (_, i) => [i + 1, String((i + 1) % 2)]) }, {});
  assert.ok(c.history.flag.length <= 8192); assert.equal(c.start, c.history.flag[0][0]);
  assert.equal(cursorValues(c, c.start - 1).flag, undefined);
  assert.equal(cursorValues(c, 25000).data, "00000011");
});

test("analyser saturated engine frames discard uncertain gaps and do not invent an edge across them", () => {
  const c = capture(); c.arm(trigger(), 100);
  const incoming: [number, string][] = Array.from({ length: 4096 }, (_, i) => [10000 + i, String((i + 1) % 2)]);
  c.ingest(14095, { flag: incoming, data: [[9000, "5"]] }, { flag: "0", data: "5" });
  assert.equal(c.overrun, true); assert.equal(c.start, 10000); assert.equal(c.fired, 10002);
  assert.deepEqual(c.history.flag, incoming.slice(0, 53));
  assert.equal(c.end, 10052); assert.equal(c.frozen, true);
  assert.equal(cursorValues(c, 9999).flag, undefined);
  assert.equal(cursorValues(c, 10000).data, "00000101");
});

test("analyser mismatch comparison catches sub-cycle pulses, X/Z and endpoint changes", () => {
  const actual: Sample[] = [[0, "00"], [2.1, "01"], [2.2, "00"], [4, "xx"], [6, "zz"], [9, "00"]];
  const ref: Sample[] = [[0, "00"], [5, "xx"], [7, "zz"], [9, "01"]];
  assert.deepEqual(mismatches(actual, ref, { start: 0, end: 9 }), [{ start: 2.1, end: 2.2 }, { start: 4, end: 5 }, { start: 6, end: 7 }, { start: 9, end: 9 }]);
  assert.deepEqual(mismatches(actual, ref, { start: 2.15, end: 2.18 }), [{ start: 2.15, end: 2.18 }]);
  assert.deepEqual(mismatches(actual, [], { start: 0, end: 9 }), []);
  assert.deepEqual(mismatches(actual, ref, { start: 10, end: 9 }), []);
});

test("analyser comparisons agree with an independent interval oracle", () => {
  let seed = 13;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
  for (let run = 0; run < 100; run++) {
    const a: Sample[] = [[0, "0"]], b: Sample[] = [[0, "0"]];
    for (let c = 1; c <= 40; c++) { if (rand() % 3 === 0) a.push([c, String(rand() % 2)]); if (rand() % 3 === 0) b.push([c, String(rand() % 2)]); }
    const errors = mismatches(a, b, { start: 0, end: 40 });
    for (let c = 0; c < 40; c++) assert.equal(errors.some((e) => e.start <= c + 0.5 && e.end > c + 0.5), valueAt(a, c) !== valueAt(b, c));
  }
});

test("analyser mapping requires compatible widths and refuses ambiguous hierarchy matches", () => {
  const port = { name: "data", width: 8 };
  assert.equal(matchSignal(port, [{ name: "tb.DATA", width: 8 }]), "tb.DATA");
  assert.equal(matchSignal(port, [{ name: "tb.data", width: 1 }]), undefined);
  assert.equal(matchSignal(port, [{ name: "a.data", width: 8 }, { name: "b.data", width: 8 }]), undefined);
  assert.equal(matchSignal(port, [{ name: "data", width: 8 }, { name: "tb.data", width: 8 }]), "data");
});

test("analyser zoom preserves the pointer time, limits to one cycle and clamps pan", () => {
  const bounds = { start: 0, end: 1000 }, range = { start: 100, end: 300 };
  assert.deepEqual(zoomRange(range, 0.5, 0.25, bounds), { start: 125, end: 225 });
  assert.deepEqual(zoomRange(range, 100, 0.5, bounds), bounds);
  assert.equal(zoomRange(range, 1e-10, 0.5, bounds).end - zoomRange(range, 1e-10, 0.5, bounds).start, 1);
  assert.deepEqual(panRange(range, -200, bounds), { start: 0, end: 200 });
  assert.deepEqual(panRange(range, 1000, bounds), { start: 800, end: 1000 });
});

test("analyser pinch zooms about its midpoint and combines two-finger pan", () => {
  const bounds = { start: 0, end: 1000 }, range = { start: 100, end: 500 };
  assert.deepEqual(gestureRange(range, 0.5, 0.5, 0, bounds), { start: 200, end: 400 });
  assert.deepEqual(gestureRange(range, 0.5, 0.5, 0.25, bounds), { start: 150, end: 350 });
  assert.deepEqual(gestureRange(range, 1, 0.5, 0.25, bounds), { start: 0, end: 400 });
});

test("analyser wheel supports pixel, line and page deltas and Shift/horizontal pan", () => {
  assert.deepEqual(wheelAction(40, 0, 0, false, 200), { pan: 0.2 });
  assert.deepEqual(wheelAction(0, 2, 1, true, 200), { pan: 0.16 });
  assert.deepEqual(wheelAction(0, -1, 2, true, 200), { pan: -1 });
  assert.deepEqual(wheelAction(0, 100000, 0, false, 200), { zoom: Math.exp(2) });
  assert.deepEqual(wheelAction(0, -100000, 0, false, 200), { zoom: Math.exp(-2) });
});

test("analyser time readouts retain resolution from seconds to femtoseconds", () => {
  assert.equal(timeLabel(0), "0 s"); assert.equal(timeLabel(2), "2 s");
  assert.equal(timeLabel(-0.002), "-2 ms"); assert.equal(timeLabel(0.000002), "2 µs");
  assert.equal(timeLabel(2e-9), "2 ns"); assert.equal(timeLabel(2e-12), "2 ps"); assert.equal(timeLabel(2e-15), "2 fs");
});

test("analyser controls and help are available in Portuguese", () => {
  const original = getLang();
  try {
    setLang("pt"); const html = analyserControls() + analyserDetails();
    for (const text of ["Exportar VCD", "Importar VCD de referência", "Fração anterior ao disparo", "Armar disparo", "Cursor selecionado", "Referência A", "Comparação", "Use a roda para ampliar"]) assert.ok(html.includes(text), text);
    assert.ok(!html.includes("Wheel to zoom"));
  } finally { setLang(original); }
});
