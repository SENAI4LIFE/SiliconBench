import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePadsAsc } from "../../src/importers/pads-asc.ts";
import { pcbToBoard, importedCircuitPart } from "../../src/core/pcb-package.ts";
import { CATALOG, fpgaTemplate } from "../../src/circuit/catalog.ts";
import { boardLabels, fittedParts, legacyPcbPins } from "../../src/circuit/boards.ts";
import { DEVKITC_MIGRATION_WARNING, emptyCircuit, pinWorld, readCircuit, releaseLegacySeating, type Rot } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { loadBoardGeometry } from "../../src/circuit/pcb-load.ts";
import { CircuitView, drawBoard } from "../../src/ui/circuit-view.ts";
import { getLang, setLang, t } from "../../src/ui/i18n.ts";

const textRecord = (layer: number) => `0 0 0 ${layer} 1\nfont\nlabel`;
test("finding 1: PADS rejects the 129th layer before parsing any later records", () => {
  const records = Array.from({ length: 128 }, (_, i) => textRecord(1000 + i));
  const prefix = "!PADS-POWERPCB-V9.5-MILS!\n*TEXT*\n";
  assert.equal(parsePadsAsc(prefix + records.join("\n")).layers.length, 128);
  assert.throws(() => parsePadsAsc(prefix + records.join("\n") + "\n" + textRecord(2000) + "\ninvalid"), /layer count limit/);
  const repeated = parsePadsAsc(prefix + Array.from({ length: 10_000 }, () => textRecord(1000)).join("\n"));
  assert.equal(repeated.layers.length, 1);
  assert.equal(repeated.layers[0].texts.length, 10_000);
});

const padsBoard = `!PADS-POWERPCB-V9.5-MILS!
*PCB*
UNITS 1
*PARTDECAL*
HEADER M 0 0 0 4 1 0 0
T0 0 0 0 0 1
T0 2.54 0 0 0 2
T0 5.08 0 0 0 3
T0 7.62 0 0 0 4
PAD 0 1
-2 1 R 0.4 P
*PART*
J1 HEADER 5 5 0 0 N
J2 HEADER 15 5 0 0 N
*ROUTE*
*SIGNAL* GND
J1.1 J2.1
5 5 1 0.2
15 5 65 0.2
J1.4 J2.4
*SIGNAL* VCC_3V3
J1.2 J2.2
*END*
`;
test("finding 3: PADS endpoint signals reach pads, connector supplies and shared-net groups", () => {
  const d = parsePadsAsc(padsBoard);
  for (const pad of d.pads) assert.equal(pad.net, pad.number === "2" ? "VCC_3V3" : pad.number === "3" ? undefined : "GND");
  assert.equal(d.nets.GND.length, 5);
  assert.equal(d.nets.VCC_3V3.length, 2);
  const part = importedCircuitPart(pcbToBoard(d));
  assert.equal(part.pins.find(p => p.id === "J1.1")?.power, 0);
  assert.equal(part.pins.find(p => p.id === "J1.2")?.kind, "power");
  assert.ok(part.groups?.some(g => ["J1.1", "J1.4", "J2.1", "J2.4"].every(id => g.includes(id))));
  assert.ok(part.groups?.some(g => g.includes("J1.2") && g.includes("J2.2")));
  assert.ok(!part.groups?.some(g => g.includes("J1.3")));
  // Section order does not affect the designator/pin lookup.
  const start = padsBoard.indexOf("*PART*"), route = padsBoard.indexOf("*ROUTE*");
  const reordered = padsBoard.slice(0, start) + padsBoard.slice(route).replace("*END*", "") + padsBoard.slice(start, route);
  assert.deepEqual(parsePadsAsc(reordered).pads.map(p => p.net), d.pads.map(p => p.net));
});

const fpga = fpgaTemplate("Board", {});
test("finding 2: version 3 preserves J2 and every FPGA pin at all rotations", () => {
  const esp = CATALOG.find(d => d.type === "esp32-devkitc-v4")!;
  for (const def of [esp, fpga]) for (const rot of [0, 90, 180, 270] as Rot[]) {
    const previous = def === esp ? { ...def, w: 21, h: 11, pins: legacyPcbPins.get(def.pins)! } : { ...def, h: 8 };
    const before = { id: "b", type: def.type, x: 10, y: 20, rot };
    const warnings: string[] = [];
    const migrated = readCircuit({ version: 2, parts: [before], wires: [], joints: [] }, [fpga], s => warnings.push(s));
    assert.equal(migrated.version, 3);
    for (const pin of def.pins) {
      const oldPin = previous.pins.find(p => p.id === pin.id)!;
      const oldAt = pinWorld(previous, before, oldPin), at = pinWorld(def, migrated.parts[0], pin);
      if (def === esp && pin.id.startsWith("J3_")) assert.equal(Math.hypot(at[0] - oldAt[0], at[1] - oldAt[1]), 1);
      else assert.deepEqual(at, oldAt, `${def.type} ${rot} ${pin.id}`);
    }
    assert.deepEqual(warnings, def === esp ? [DEVKITC_MIGRATION_WARNING] : []);
    warnings.length = 0;
    const reloaded = readCircuit(JSON.parse(JSON.stringify(migrated)), [fpga], s => warnings.push(s));
    assert.deepEqual(reloaded, migrated);
    assert.deepEqual(warnings, []);
  }
});

test("finding 2: migrated seating retains solder, wires, null contacts and previous overrides", () => {
  const esp = CATALOG.find(d => d.type === "esp32-devkitc-v4")!;
  for (const version of [1, 2]) for (const rot of [0, 90, 180, 270] as Rot[]) for (const hostType of ["perfboard", "breadboard-full"]) {
    const hostDef = CATALOG.find(d => d.type === hostType)!;
    const host = { id: "host", type: hostType, x: 0, y: 0 };
    const board = { id: "b", type: esp.type, x: 2, y: 2, rot };
    const previous = { ...esp, w: 21, h: 11, pins: legacyPcbPins.get(esp.pins)! };
    const holes = new Map(hostDef.pins.map(p => [pinWorld(hostDef, host, p).map(n => n.toFixed(5)).join(","), `host:${p.id}`]));
    const raw = { version, parts: [host, board], wires: [{ id: "w", a: "b:J2_1", b: "b:J3_2" }],
      joints: hostDef.solder ? hostDef.pins.map(p => ({ at: `host:${p.id}`, quality: "good" })) : [],
      legacySeating: { "b:J2_2": "host:" + hostDef.pins[0].id, "b:J2_3": null } };
    const doc = readCircuit(raw);
    assert.deepEqual(doc.wires, raw.wires);
    assert.deepEqual(doc.joints, raw.joints);
    const nets = buildNets(doc);
    for (const pin of previous.pins) {
      const key = `b:${pin.id}`;
      const expected = Object.hasOwn(raw.legacySeating, key) ? Reflect.get(raw.legacySeating, key) ?? undefined
        : holes.get(pinWorld(previous, board, pin).map(n => n.toFixed(5)).join(","));
      assert.equal(nets.seated.get(key), expected, `${version} ${rot} ${hostType} ${key}`);
      if (expected) assert.equal(nets.net(key), nets.net(expected));
    }
    assert.equal(nets.net("b:J2_1"), nets.net("b:J3_2"));
    assert.deepEqual([...buildNets(readCircuit(JSON.parse(JSON.stringify(doc)))).seated], [...nets.seated]);
    releaseLegacySeating(doc, "host");
    assert.equal(doc.legacySeating, undefined);
  }
});

test("finding 2: circuit view displays the translated migration warning once per old load", () => {
  const language = getLang();
  const view = Object.assign(Object.create(CircuitView.prototype), { extra: [fpga], doc: emptyCircuit(), snapshot() {}, changed() {}, fit() {}, mounted: false });
  try {
    setLang("pt");
    view.load({ version: 2, parts: [{ id: "b", type: "esp32-devkitc-v4", x: 0, y: 0 }] });
    assert.equal(view.migrationWarning, DEVKITC_MIGRATION_WARNING);
    assert.notEqual(t(DEVKITC_MIGRATION_WARNING), DEVKITC_MIGRATION_WARNING);
    const markup = Reflect.get(CircuitView.prototype, "template").call({ fpga, migrationWarning: view.migrationWarning, tool: "select", alloy: "Sn63Pb37", tipTemp: 350 }) as string;
    assert.ok(markup.includes(`<p data-migration-warning>${t(DEVKITC_MIGRATION_WARNING)}</p>`));
    view.load(JSON.parse(JSON.stringify(view.doc)));
    assert.equal(view.migrationWarning, "");
  } finally { setLang(language); }
});

test("finding 4: upside-down CAD text turns in place and covers the same area", async () => {
  await loadBoardGeometry("arduino-nano");
  const def = CATALOG.find(d => d.type === "arduino-nano")!;
  const cad = def.style!.pcb!.texts!.find(t => t.part === "IC3" && t.role === "reference")!;
  const label = boardLabels(def).find(l => l.id === "ref-IC3")!;
  assert.equal(cad.rotation, 135);
  assert.equal(cad.anchor, "start");
  // Readable (within +-90 degrees) with the anchor swapped, as on the real board read from the top.
  assert.equal(label.rotate, -45);
  assert.equal(label.anchor, "end");
  // The printed area is unchanged: the CAD box (rotated 135 about its start anchor) equals the label box.
  const size = label.size, w = 0.6 * size * [...cad.text].length, a = cad.rotation * Math.PI / 180;
  const corners = [[0, -size], [w, -size], [0, size * .25], [w, size * .25]].map(([u, v]) => [cad.at[0] + u * Math.cos(a) - v * Math.sin(a), cad.at[1] + u * Math.sin(a) + v * Math.cos(a)]);
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  const expected = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const nudge = Math.hypot(label.box[0] - expected[0], label.box[1] - expected[1]);
  assert.ok(nudge <= .25 + 1e-9, `moved ${nudge}`);
  assert.ok(Math.abs(label.box[2] - expected[2]) < 1e-9 && Math.abs(label.box[3] - expected[3]) < 1e-9);
  assert.match(drawBoard(def), /text-anchor="end"[^>]*transform="rotate\(-45 [^)]+\)"[^>]*>IC3<\/text>/);
});

test("finding 5: V4 C15 keeps its CAD footprint without a fitted body", () => {
  const def = CATALOG.find(d => d.type === "esp32-devkitc-v4")!;
  const c = def.style!.components!.find(c => c.ref === "C15")!;
  assert.ok(!fittedParts(def.type).has("C15"));
  assert.equal(c.populated, false);
  assert.equal(c.w, 0); assert.equal(c.h, 0);
  assert.ok(def.style!.pcb!.parts.some(p => p.ref === "C15"));
  const drawing = drawBoard(def).match(/<g[^>]*data-ref="C15"[^>]*>([\s\S]*?)<\/g>/)![1];
  assert.match(drawing, /<rect[^>]*width="0" height="0"/);
});

test("findings 6 and 8: CAD boot/reset controls have pressable caps and translated tooltips", async () => {
  const language = getLang();
  try {
    for (const type of ["esp32-s3-devkitc-1", "esp32-devkitc-v4"]) {
      await loadBoardGeometry(type);
      const def = CATALOG.find(d => d.type === type)!;
      setLang("en"); const english = drawBoard(def);
      setLang("pt"); const portuguese = drawBoard(def);
      const controls = def.style!.components!.filter(c => c.control);
      assert.equal(controls.length, 2);
      for (const c of controls) {
        const group = new RegExp(`<g[^>]*data-board-button="${c.ref}"[^>]*>([\\s\\S]*?)</g>`).exec(portuguese)?.[1];
        assert.ok(group, `${type} ${c.ref}`);
        assert.match(group, /<circle[^>]*class="cv-btn-cap"/);
        assert.notEqual(t(c.name), c.name); assert.notEqual(t(c.detail), c.detail);
        assert.ok(group.includes(t(c.name)) && group.includes(t(c.detail)));
        assert.ok(!group.includes(c.detail));
      }
      assert.notEqual(portuguese, english);
    }
  } finally { setLang(language); }
});

test("finding 7: Ctrl/Meta+S saves embedded projects without retaining their contents", () => {
  const main = readFileSync(new URL("../../src/main.ts", import.meta.url), "utf8");
  const save = main.split(/\r?\n/).find(line => line.includes('e.key.toLowerCase() === "s"'))!;
  const handler = new Function("e", "bench", "embedded", "rememberProject", save);
  for (const embedded of [null, { options: {} }, { project: { contents: "embedded" } }]) for (const modifier of ["ctrlKey", "metaKey"]) {
    let saved = 0, remembered = 0, prevented = false;
    handler({ [modifier]: true, key: "S", preventDefault() { prevented = true; } },
      { saveProject() { saved++; }, projectFile() { return {}; } }, embedded, () => { remembered++; });
    assert.equal(saved, 1); assert.equal(prevented, true);
    assert.equal(remembered, embedded && "project" in embedded ? 0 : 1);
  }
});
