import { loadBoardGeometry } from "../src/circuit/pcb-load.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG, fpgaTemplate, GPIO_HEADER } from "../src/circuit/catalog.ts";
import { emptyCircuit, pinWorld, readCircuit, type CircuitDoc } from "../src/circuit/model.ts";
import { buildNets } from "../src/circuit/nets.ts";
import { evaluate } from "../src/circuit/sim.ts";
import { drawBoard, drawPart } from "../src/ui/circuit-view.ts";
import { readFileSync } from "node:fs";

type Body = { x: number; y: number; w: number; h: number; rot?: number };
const corners = (c: Body): number[][] => {
  const a = (c.rot ?? 0) * Math.PI / 180, x = c.x + c.w / 2, y = c.y + c.h / 2;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + u * c.w / 2 * Math.cos(a) - v * c.h / 2 * Math.sin(a), y + u * c.w / 2 * Math.sin(a) + v * c.h / 2 * Math.cos(a)]);
};
const bodiesOverlap = (a: Body, b: Body): boolean => {
  if (!a.w || !a.h || !b.w || !b.h) return false;
  const p = corners(a), q = corners(b);
  return [p, q].every(poly => poly.every((v, i) => {
    const end = poly[(i + 1) % 4], nx = end[1] - v[1], ny = v[0] - end[0], gap = 0.01 * Math.hypot(nx, ny);
    const pa = p.map(r => r[0] * nx + r[1] * ny), pb = q.map(r => r[0] * nx + r[1] * ny);
    return Math.min(...pa) < Math.max(...pb) - gap && Math.min(...pb) < Math.max(...pa) - gap;
  }));
};

const doc = (parts: CircuitDoc["parts"], wires: CircuitDoc["wires"] = [], joints: CircuitDoc["joints"] = []): CircuitDoc => ({ ...emptyCircuit(), parts, wires, joints });

await Promise.all(["arduino-nano", "arduino-uno-r3", "arduino-mega-2560", "icebreaker"].map(loadBoardGeometry));

test("catalog parts have unique pin ids and pins inside their outline", () => {
  for (const d of CATALOG) {
    const ids = new Set(d.pins.map((p) => p.id));
    assert.equal(ids.size, d.pins.length, d.type);
    for (const p of d.pins) assert.ok(p.x >= 0 && p.y >= 0 && p.x < d.w && p.y < d.h, `${d.type} ${p.id}`);
    for (const g of d.groups ?? []) for (const id of g) assert.ok(ids.has(id), `${d.type} group ${id}`);
  }
  assert.equal(GPIO_HEADER.filter((n) => n.startsWith("GPIO")).length, 36);
  assert.equal(CATALOG.find((d) => d.type === "breadboard-full")!.pins.length, 630 + 4 * 50);
});

test("breadboard columns join a-e but not across the gap", () => {
  const n = buildNets(doc([{ id: "bb", type: "breadboard-half", x: 0, y: 0 }]));
  assert.equal(n.net("bb:a1"), n.net("bb:e1"));
  assert.notEqual(n.net("bb:e1"), n.net("bb:f1"));
  assert.notEqual(n.net("bb:a1"), n.net("bb:a2"));
  assert.equal(n.net("bb:tp1"), n.net("bb:tp29"));
});

test("LED and resistor on a breadboard light from the rails", () => {
  const bb = CATALOG.find((d) => d.type === "breadboard-half")!;
  const at = (id: string) => pinWorld(bb, { id: "bb", type: bb.type, x: 0, y: 0 }, bb.pins.find((q) => q.id === id)!);
  const [rx, ry] = at("a3"), [lx, ly] = at("e7");
  const c = doc([
    { id: "bb", type: "breadboard-half", x: 0, y: 0 },
    { id: "r1", type: "resistor", x: rx, y: ry },
    { id: "d1", type: "led", x: lx, y: ly - 2 },
    { id: "u", type: "arduino-uno-r3", x: 0, y: 30 }
  ], [{ id: "w1", a: "u:5V", b: "bb:b3" }, { id: "w2", a: "bb:c8", b: "u:GND_5" }]);
  const s = evaluate(c, buildNets(c));
  assert.equal(s.leds.get("d1"), true);
  assert.deepEqual(s.warnings, []);
  c.parts[2] = { ...c.parts[2], rot: 180, x: lx - 1, y: ly };
  assert.equal(evaluate(c, buildNets(c)).leds.get("d1"), false, "reversed LED stays dark");
});

test("LED straight across the supply warns about the missing resistor", () => {
  const c = doc([{ id: "d1", type: "led", x: 0, y: 0 }, { id: "u", type: "arduino-uno-r3", x: 10, y: 10 }], [{ id: "w1", a: "u:5V", b: "d1:A" }, { id: "w2", a: "d1:K", b: "u:GND_6" }]);
  assert.deepEqual(evaluate(c, buildNets(c)).warnings, ["no-resistor:d1"]);
});

test("button with pull-up reads high until pressed, and shorts are reported", () => {
  const c = doc([
    { id: "u", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "r", type: "resistor", x: 40, y: 0 }, { id: "b", type: "button", x: 50, y: 0 }
  ], [{ id: "w1", a: "u:5V", b: "r:1" }, { id: "w2", a: "r:2", b: "b:1" }, { id: "w3", a: "b:3", b: "u:GND_5" }, { id: "w4", a: "b:2", b: "u:D2" }]);
  assert.equal(evaluate(c, buildNets(c)).level("u:D2"), 1);
  c.parts[2].pressed = true;
  assert.equal(evaluate(c, buildNets(c)).level("u:D2"), 0);
  c.wires.push({ id: "w5", a: "u:5V", b: "u:GND_t" });
  assert.ok(evaluate(c, buildNets(c)).warnings.some((w) => w.startsWith("short:")));
});

test("perfboard holes connect only when soldered; cold joints stay open and long ones bridge", () => {
  const pb = CATALOG.find((d) => d.type === "perfboard")!;
  const hole = pb.pins.find((p) => p.id === "h2_2")!;
  const c = doc([{ id: "pb", type: "perfboard", x: 0, y: 0 }, { id: "d1", type: "led", x: hole.x, y: hole.y - 2 }, { id: "u", type: "arduino-uno-r3", x: 0, y: 40 }],
    [{ id: "w1", a: "u:5V", b: "pb:h2_2" }, { id: "w2", a: "d1:K", b: "u:GND_5" }]);
  let n = buildNets(c);
  assert.deepEqual(n.unsoldered.sort(), ["pb:h2_2", "pb:h2_3"]);
  assert.notEqual(n.net("d1:A"), n.net("u:5V"));
  c.joints.push({ at: "pb:h2_2", quality: "cold" });
  n = buildNets(c);
  assert.notEqual(n.net("d1:A"), n.net("u:5V"));
  c.joints[0].quality = "good";
  n = buildNets(c);
  assert.equal(n.net("d1:A"), n.net("u:5V"));
  c.joints.push({ at: "pb:h2_3", quality: "bridge", bridge: "pb:h2_2" });
  n = buildNets(c);
  assert.equal(n.net("d1:K"), n.net("d1:A"), "bridge shorts the LED");
});

test("FPGA template maps header pins to FPGA pins and the engine drives them", () => {
  const def = fpgaTemplate("DE board", { GPIO0: "PIN_T21" });
  const c = doc([{ id: "f", type: "fpga-board", x: 0, y: 0 }, { id: "d1", type: "led", x: 0, y: 20 }, { id: "r", type: "resistor", x: 0, y: 30 }],
    [{ id: "w1", a: "f:P1", b: "d1:A" }, { id: "w2", a: "d1:K", b: "r:1" }, { id: "w3", a: "r:2", b: "f:P12" }]);
  const n = buildNets(c, [def]);
  assert.equal(def.pins[0].fpga, "PIN_T21");
  assert.equal(evaluate(c, n, { drive: new Map([["f:P1", 1]]) }).leds.get("d1"), true);
  assert.equal(evaluate(c, n, { drive: new Map([["f:P1", 0]]) }).leds.get("d1"), false);
});

test("readCircuit drops malformed entries", () => {
  const d = readCircuit({ parts: [{ id: "a1", type: "led", x: 1, y: 2 }, { id: "a1", type: "led", x: 1, y: 2 }, { id: "<x>", type: "led", x: 0, y: 0 }, { id: "b", type: "nope", x: 0, y: 0 }],
    wires: [{ id: "w", a: "a1:A", b: "zz:1" }, { id: "w2", a: "a1:A", b: "a1:K", color: "red" }], joints: [{ at: "a1:A", quality: "melted" }] });
  assert.equal(d.parts.length, 1);
  assert.deepEqual(d.wires, [{ id: "w2", a: "a1:A", b: "a1:K" }]);
  assert.equal(d.joints.length, 0);
});

test("resistor chains between opposite supplies leave every middle net undefined", () => {
  const c = doc([{ id: "u", type: "arduino-uno-r3", x: 0, y: 0 }, { id: "r1", type: "resistor", x: 40, y: 0 }, { id: "r2", type: "resistor", x: 40, y: 5 }, { id: "r3", type: "resistor", x: 40, y: 10 }],
    [{ id: "w1", a: "u:5V", b: "r1:1" }, { id: "w2", a: "r1:2", b: "r2:1" }, { id: "w3", a: "r2:2", b: "r3:1" }, { id: "w4", a: "r3:2", b: "u:GND_5" }]);
  const s = evaluate(c, buildNets(c));
  assert.equal(s.level("r1:2"), null);
  assert.equal(s.level("r2:2"), null);
});

test("readCircuit rejects unknown pins and joints off solderable boards", () => {
  const d = readCircuit({ parts: [{ id: "d", type: "led", x: 0, y: 0 }, { id: "pb", type: "perfboard", x: 0, y: 10 }],
    wires: [{ id: "w1", a: "d:A", b: "d:ZZ" }], joints: [{ at: "d:A", quality: "bridge", bridge: "d:K" }, { at: "pb:h0_0", quality: "bridge", bridge: "pb:h5_5" }, { at: "pb:h1_1", quality: "bridge", bridge: "pb:h1_2" }] });
  assert.equal(d.wires.length, 0);
  assert.deepEqual(d.joints, [{ at: "pb:h0_0", quality: "good" }, { at: "pb:h1_1", quality: "bridge", bridge: "pb:h1_2" }]);
});

test("open boards follow their documented pin numbering", () => {
  const def = (t: string) => CATALOG.find((d) => d.type === t)!;
  const pin = (t: string, id: string) => def(t).pins.find((p) => p.id === id)!;
  assert.equal(pin("arduino-nano", "P16").label, "D13");
  assert.equal(pin("arduino-nano", "P30").label, "VIN");
  assert.equal(pin("arduino-nano", "P1").x, pin("arduino-nano", "P30").x, "pin 30 faces pin 1");
  assert.equal(pin("raspberry-pi-pico", "P1").label, "GP0");
  assert.equal(pin("raspberry-pi-pico", "P40").label, "VBUS");
  assert.equal(pin("raspberry-pi-pico", "P21").x, pin("raspberry-pi-pico", "P20").x, "pin 21 faces pin 20");
  assert.equal(pin("stm32-blue-pill", "H1_1").label, "VBAT");
  assert.equal(pin("stm32-blue-pill", "H2_20").label, "B12");
  assert.equal(pin("icebreaker", "P1A_1").fpga, "4");
  assert.equal(pin("icebreaker", "P2_10").fpga, "18");
  assert.ok(Math.abs(pin("arduino-mega-2560", "D53").x - (96.52 + 0.0256) / 2.54 + 0.5) < 0.0051);
  for (const d of CATALOG.filter((x) => x.category === "boards")) for (const u of [d.source?.url, ...(d.docs ?? []).map((x) => x.url)]) if (u) assert.match(u, /^https:\/\//, d.type);
});

test("an Arduino Nano runs a sketch on its own pin numbering", async () => {
  const { AvrUno } = await import("../src/mcu/avr.ts");
  const uno = new AvrUno(":0A000000259A2D9A5A9A09B1FECFF5\n:00000001FF");
  uno.run(1, 1e9);
  const nano = CATALOG.find((d) => d.type === "arduino-nano")!;
  assert.equal(nano.role, "avr");
  assert.equal(uno.pin(nano.pins.find((p) => p.id === "P16")!.label!), "high");
});

test("on-board components and silkscreen stay clear of headers, pin labels and each other", () => {
  for (const d of CATALOG.filter((x) => x.style)) {
    const st = d.style!, comps = st.components ?? [];
    assert.ok(comps.some((c) => c.kind === "ic" || c.kind === "module"), `${d.type} has a processor`);
    const over = (a: number[], b: number[]) => a[0] < b[0] + b[2] - 0.01 && b[0] < a[0] + a[2] - 0.01 && a[1] < b[1] + b[3] - 0.01 && b[1] < a[1] + a[3] - 0.01;
    const at = new Set(d.pins.map((q) => `${q.x},${q.y}`));
    const bands = d.pins.flatMap((q) => {
      const pcbLabel = st.pinLabels?.[q.id];
      if (pcbLabel) return [{ pin: q.label ?? q.id, rect: [pcbLabel[0] - 0.43, pcbLabel[1] - pcbLabel[2], 0.86, pcbLabel[2] + 0.02] }];
      if (at.has(`${q.x},${q.y - 1}`) && at.has(`${q.x},${q.y + 1}`)) return [];
      const below = at.has(`${q.x},${q.y - 1}`) ? true : at.has(`${q.x},${q.y + 1}`) ? false : q.y < d.h / 2;
      return [{ pin: q.label ?? q.id, rect: below ? [q.x - 0.5, q.y + 0.55, 1, 0.75] : [q.x - 0.5, q.y - 1.05, 1, 0.75] }];
    });
    const silks = (st.silk ?? []).map((t) => {
      const width = 0.6 * t.size * t.text.length;
      const dx = t.anchor === "start" ? 0 : t.anchor === "end" ? -width : -width / 2;
      // SVG text coordinates are the anchor on the baseline. Rotate all corners
      // so middle/end anchors and both supported rotations use the same bounds.
      const corners = [[dx, -t.size], [dx + width, -t.size], [dx, 0], [dx + width, 0]].map(([x, y]) =>
        t.rotate === 90 ? [t.x - y, t.y + x] : t.rotate === 270 ? [t.x + y, t.y - x] : [t.x + x, t.y + y]);
      const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
      return { text: t.text, rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] };
    });
    silks.forEach((t, i) => {
      const [x, y, w, h] = t.rect;
      assert.ok(x >= -0.5 && y >= -0.5 && x + w <= d.w - 0.5 && y + h <= d.h - 0.5, `${d.type} silk ${t.text} outside`);
      for (const hd of st.headers) assert.ok(!over(t.rect, hd), `${d.type} silk ${t.text} on a header`);
      for (const band of bands) assert.ok(!over(t.rect, band.rect), `${d.type} silk ${t.text} covers pin ${band.pin}`);
      for (const c of comps) assert.ok(!over(t.rect, [c.x, c.y, c.w, c.h + (c.kind === "led" || c.kind === "button" ? 0.7 : 0)]), `${d.type} silk ${t.text} overlaps ${c.ref}`);
      for (const o of silks.slice(i + 1)) assert.ok(!over(t.rect, o.rect), `${d.type} silk ${t.text} overlaps ${o.text}`);
    });
    comps.forEach((c, i) => {
      const r = [c.x, c.y, c.w, c.h];
      const edge = c.kind === "usb" || c.kind === "jack" ? st.pcb ? 3 : 1.6 : 0.01;
      assert.ok(corners(c).every(([x, y]) => x >= -0.5 - edge && y >= -0.5 - edge && x <= d.w - 0.5 + edge && y <= d.h - 0.5 + edge), `${d.type} ${c.ref} outside`);
      for (const hd of st.headers) assert.ok(!over(r, hd), `${d.type} ${c.ref} on a header`);
      const drawn = [c.x, c.y, c.w, c.h + (c.kind === "led" || c.kind === "button" ? 0.7 : 0)];
      if (c.kind !== "passive") for (const band of bands) {
        const [x, y, w, h] = band.rect;
        assert.ok(st.pcb ? !bodiesOverlap(c, { x, y, w, h }) : !over(drawn, band.rect), `${d.type} ${c.ref} covers the label of pin ${band.pin}`);
      }
      comps.slice(i + 1).forEach((o) => assert.ok(st.pcb ? c.side !== o.side || !bodiesOverlap(c, o) : !over(r, [o.x, o.y, o.w, o.h]), `${d.type} ${c.ref} overlaps ${o.ref}`));
      assert.ok(c.ref && (st.pcb ? typeof c.name === "string" : c.name) && c.detail, `${d.type} component text`);
    });
  }
});


test("Espressif headers match PCB markings with J3 above J1/J2 and antenna left", () => {
  const cases: [string, string, string[], number][] = [
    ["esp32-s3-devkitc-1", "J1", ["3V3 3V3 RST 4 5 6 7 15 16 17 18 8 3 46 9 10 11 12 13 14 5V G", "G TX RX 1 2 42 41 40 39 38 37 36 35 0 45 48 47 21 20 19 G G"], 9],
    ["esp32-c3-devkitm-1", "J1", ["GND 3V3 3V3 2 3 GND RST GND 0 1 10 GND 5V 5V GND", "GND TX RX GND 9 8 GND 7 6 5 4 GND 18 19 GND"], 9],
    ["esp32-c6-devkitc-1", "J1", ["3V3 RST 4 5 6 7 0 1 8 10 11 2 3 5V G NC", "G TX RX 15 23 22 21 20 19 18 9 G 13 12 G NC"], 9],
    ["esp32-s2-saola-1", "J2", ["3V3 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 5V GND", "GND RST 46 45 RX TX 42 41 40 39 38 37 36 35 34 33 26 21 20 19 18"], 10]
  ];
  for (const [type, first, tables, gap] of cases) {
    const d = CATALOG.find((d) => d.type === type)!;
    assert.ok(d, type);
    assert.equal(d.pins.length, tables.join(" ").split(" ").length);
    tables.forEach((table, side) => table.split(" ").forEach((label, i) => {
      const p = d.pins.find((p) => p.id === `${side ? "J3" : first}_${i + 1}`)!;
      assert.deepEqual([p.label, p.x, p.y], [label, i, (1 - side) * gap], `${type} ${p.id}`);
    }));
  }
  const m = CATALOG.find((d) => d.type === "esp32-devkitm-1")!;
  const labels = "GND 3V3 36 37 38 39 RST 34 35 32 33 25 26 27 14 5V GND 12 13 15 2 0 4 9 10 5 18 23 19 22 21 TX RX GND".split(" ");
  assert.equal(m.pins.length, 34);
  labels.forEach((label, i) => {
    const p = m.pins.find((p) => p.id === `P${i + 1}`)!;
    assert.deepEqual([p.label, p.x, p.y], [label, i < 17 ? i : 33 - i, i < 17 ? 9 : 0]);
  });
});

test("Espressif controls, USB identities, fitted parts and power LEDs match official sources", () => {
  const cases: [string, boolean | undefined, string, string, string, string, string?][] = [
    ["esp32-s3-devkitc-1", undefined, "U4", "U3", "U2", "3.3 V", "38"],
    ["esp32-c3-devkitm-1", true, "U4", "U3", "U2", "5 V", "8"],
    ["esp32-c6-devkitc-1", false, "U4", "U3", "U2", "3.3 V", "8"],
    ["esp32-devkitm-1", true, "U4", "U3", "U2", "3.3 V"],
    ["esp32-s2-saola-1", true, "U1", "U4", "U5", "3.3 V", "18"]
  ];
  for (const [type, resetAbove, moduleRef, bridgeRef, regulatorRef, rail, rgbPin] of cases) {
    const d = CATALOG.find((d) => d.type === type)!;
    const components = d.style!.components!;
    const component = (ref: string) => {
      const matches = components.filter((c) => c.ref === ref);
      assert.equal(matches.length, 1, `${type} ${ref}`);
      return matches[0];
    };
    const boot = component("BOOT"), reset = component("RESET"), uart = component("USB-UART");
    if (resetAbove !== undefined) assert.equal(reset.y < boot.y, resetAbove, type);
    if (resetAbove) {
      const usbCenter = uart.y + uart.h / 2;
      assert.ok(reset.y + reset.h / 2 < usbCenter && boot.y + boot.h / 2 > usbCenter, type);
    } else {
      const native = component("USB");
      assert.ok(native.y + native.h <= uart.y, type);
      assert.match(native.name, /native/);
      assert.match(native.detail, /native USB/);
    }
    assert.match(uart.name, /UART/);
    assert.match(uart.detail, /USB-to-UART bridge/);
    assert.equal(component(moduleRef).kind, "module");
    assert.equal(component(bridgeRef).name, "CP2102N-A02-GQFN28");
    assert.equal(component(regulatorRef).name, "SGM2212-3.3XKC3G/TR");
    const power = component("D5");
    assert.equal(power.kind, "led");
    assert.equal(power.name, `${rail} power LED`);
    assert.ok(power.detail.includes(`${rail} rail`));
    assert.equal(power.pin, undefined, "power LED is independent of GPIO");
    if (rgbPin) {
      const rgb = component("RGB");
      assert.equal(rgb.pin, rgbPin);
      assert.ok(d.pins.some((p) => p.label === rgb.pin));
      assert.match(rgb.detail, new RegExp(`GPIO${rgbPin}\\b`));
      assert.equal(components.filter((c) => c.kind === "led").length, 2);
    } else assert.equal(components.filter((c) => c.kind === "led").length, 1);
  }
});

test("Espressif notes retain guide signal names and GPIO mappings for printed markings", () => {
  const note = (type: string) => CATALOG.find((d) => d.type === type)!.note!;
  assert.match(note("esp32-c3-devkitm-1"), /GPIOs.*IO0-IO10, IO18\/IO19/);
  assert.match(note("esp32-c3-devkitm-1"), /TX=GPIO21, RX=GPIO20/);
  assert.match(note("esp32-devkitm-1"), /I34-I39.*input-only/);
  assert.match(note("esp32-devkitm-1"), /P32 prints TX, guide RXD0=GPIO3; P33 prints RX, guide TXD0=GPIO1/);
  assert.match(note("esp32-s2-saola-1"), /RX=GPIO44 \(IO44\), TX=GPIO43 \(IO43\), 5V=guide 5V0/);
});

test("new Espressif boards have distinct modules, documented metadata and connected grounds", () => {
  const boards = CATALOG.filter((d) => /^esp32-(s3-devkitc-1|c3-devkitm-1|c6-devkitc-1|devkitm-1|s2-saola-1)$/.test(d.type));
  assert.equal(boards.length, 5);
  for (const d of boards) {
    assert.equal(d.role, "board");
    assert.equal(d.run, "Pinout and wiring only. This chip is not emulated.");
    assert.match(d.source!.url, /^https:\/\/docs\.espressif\.com\/projects\/esp-dev-kits\//);
    assert.ok(d.docs!.some((x) => /schematic/i.test(x.label) && /\.pdf$/.test(x.url)));
    assert.ok(d.licence && d.mcu && d.note);
    assert.equal(new Set(d.pins.map((p) => p.id)).size, d.pins.length);
    const c = doc([{ id: "b", type: d.type, x: 0, y: 0 }]), nets = buildNets(c);
    const ground = d.pins.filter((p) => /^(G|GND)$/.test(p.label!));
    assert.ok(ground.length > 1);
    for (const p of d.pins) {
      assert.equal(p.power, /^(G|GND)$/.test(p.label!) ? 0 : /^(3V3|5V|5V0)$/.test(p.label!) ? 1 : undefined, `${d.type} ${p.id}`);
      if (p.power === 0) assert.equal(nets.net(`b:${p.id}`), nets.net(`b:${ground[0].id}`));
      if (p.label === "NC") assert.ok(!(d.groups ?? []).some((g) => g.includes(p.id)), "NC must remain isolated");
    }
    assert.ok(d.style!.components!.some((c) => c.kind === "module" && /^ESP32/.test(c.name)));
  }
  assert.equal(new Set(boards.map((d) => d.style!.components!.find((c) => c.kind === "module")!.name)).size, 5);
});

test("board finishes and Pico mounting geometry are explicit", () => {
  const types = ["arduino-uno-r3", "arduino-nano", "arduino-mega-2560", "raspberry-pi-pico", "stm32-blue-pill", "icebreaker", "esp32-s3-devkitc-1", "esp32-c3-devkitm-1", "esp32-c6-devkitc-1", "esp32-devkitm-1", "esp32-s2-saola-1"];
  for (const type of types) {
    const d = CATALOG.find((d) => d.type === type)!;
    assert.ok(d.style!.outline!.length >= 4, type);
    assert.ok(d.style!.pcb ? d.style!.pcb.silk.top.length > 0 : d.style!.silk!.length > 0, type);
    assert.ok(["glossy", "matte"].includes(d.style!.finish!), type);
  }
  assert.equal(CATALOG.find((d) => d.type === "arduino-nano")!.style!.holes!.length, 6);
  const pico = CATALOG.find((d) => d.type === "raspberry-pi-pico")!;
  assert.equal(pico.w * 2.54, 51);
  assert.equal(pico.h * 2.54, 21);
  const holes = pico.style!.holes!;
  assert.equal(holes.length, 4);
  for (const [x, y, r] of holes) {
    assert.ok(Math.abs(r * 2 * 2.54 - 2.1) < 1e-9);
    assert.ok(x - r >= -0.5 && x + r <= pico.w - 0.5 && y - r >= -0.5 && y + r <= pico.h - 0.5);
  }
  assert.ok(Math.abs((holes[1][0] - holes[0][0]) * 2.54 - 47) < 1e-9);
  assert.ok(Math.abs((holes[2][1] - holes[0][1]) * 2.54 - 11.4) < 1e-9);
});

/** Sample the compact SVG copper paths, including the interior of every segment and arc. */
function copperSamples(path: string): number[][] {
  const tokens = path.match(/[MLHVAmlhv]|-?\d+(?:\.\d+)?/g) ?? [];
  assert.equal(tokens.join(""), path.replace(/\s/g, ""), "only supported SVG commands and finite numbers");
  const points: number[][] = []; let i = 0, x = 0, y = 0;
  const number = () => { const n = Number(tokens[i++]); assert.ok(Number.isFinite(n)); return n; };
  while (i < tokens.length) {
    const cmd = tokens[i++], a = [x, y];
    if (cmd === "M") { x = number(); y = number(); points.push([x, y]); continue; }
    if (cmd === "A") {
      let r = number(); assert.equal(number(), r); assert.equal(number(), 0);
      const large = number(), sweep = number(), ex = number(), ey = number(), dx = (x - ex) / 2, dy = (y - ey) / 2;
      const half = Math.hypot(dx, dy); r = Math.max(r, half);
      const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, r * r - half * half)) / half;
      const cx = (x + ex) / 2 + factor * dy, cy = (y + ey) / 2 - factor * dx;
      const start = Math.atan2(y - cy, x - cx); let angle = Math.atan2(ey - cy, ex - cx) - start;
      if (sweep && angle < 0) angle += 2 * Math.PI;
      if (!sweep && angle > 0) angle -= 2 * Math.PI;
      const n = Math.max(1, Math.ceil(Math.abs(angle) * r / 0.04));
      for (let j = 1; j <= n; j++) points.push([cx + r * Math.cos(start + angle * j / n), cy + r * Math.sin(start + angle * j / n)]);
      x = ex; y = ey; continue;
    }
    if (cmd === "L") { x = number(); y = number(); }
    else if (cmd === "l") { x += number(); y += number(); }
    else if (cmd === "H") x = number();
    else if (cmd === "h") x += number();
    else if (cmd === "V") y = number();
    else if (cmd === "v") y += number();
    else assert.fail(`Unexpected copper command ${cmd}`);
    const n = Math.max(1, Math.ceil(Math.hypot(x - a[0], y - a[1]) / 0.04));
    for (let j = 1; j <= n; j++) points.push([a[0] + (x - a[0]) * j / n, a[1] + (y - a[1]) * j / n]);
  }
  return points;
}

function polygonDistance(p: number[], polygon: number[][]): { inside: boolean; distance: number } {
  let inside = false, distance = Infinity;
  polygon.forEach((b, i) => {
    const a = polygon[(i + polygon.length - 1) % polygon.length], dx = b[0] - a[0], dy = b[1] - a[1];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    distance = Math.min(distance, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  });
  return { inside, distance };
}

test("official PCB datasets parse, retain all physical parts and match every header pin", () => {
  const expected: [string, number, number, number][] = [
    ["arduino-nano", 32, 167, 43], ["arduino-uno-r3", 115, 308, 82],
    ["arduino-mega-2560", 64, 392, 152], ["icebreaker", 133, 558, 157]
  ];
  for (const [type, parts, pads, vias] of expected) {
    const def = CATALOG.find(d => d.type === type)!, pcb = def.style!.pcb!;
    assert.deepEqual(JSON.parse(JSON.stringify(pcb)), pcb);
    assert.ok(Buffer.byteLength(readFileSync(new URL(`../src/circuit/pcb/${type}.ts`, import.meta.url))) < 82_000);
    assert.equal(pcb.parts.length, parts); assert.equal(pcb.pads.length, pads); assert.equal(pcb.vias.length, vias);
    assert.equal(pcb.viaDrills.length, vias);
    assert.ok(pcb.viaDrills.every((r, i) => r > 0 && r < pcb.vias[i][2]));
    assert.equal(def.style!.components!.length, parts);
    assert.deepEqual(def.style!.components!.map(c => c.ref), pcb.parts.map(p => p.ref));
    assert.equal(pcb.source.licence, "CC BY-SA 4.0");
    assert.ok(def.docs!.some(d => d.url === pcb.source.url));
    assert.match(pcb.transform, /2\.54/);
    assert.equal(Object.keys(pcb.pinPads).length, def.pins.length);
    for (const pin of def.pins) {
      const pad = pcb.pads[pcb.pinPads[pin.id]];
      assert.ok(pad && Math.hypot(pin.x - pad[0], pin.y - pad[1]) < 0.05, `${type} ${pin.id} on its header pad`);
      assert.equal(pad[6], "both");
    }
    for (const pad of pcb.pads) {
      assert.ok(pad.slice(0, 5).every(Number.isFinite)); assert.ok(pad[2] > 0 && pad[3] > 0);
      assert.ok(["rect", "circle", "oblong"].includes(pad[5])); assert.ok(["top", "bottom", "both"].includes(pad[6]));
    }
  }
  const uno = CATALOG.find(d => d.type === "arduino-uno-r3")!;
  assert.equal(uno.role, "avr"); assert.equal(uno.pins.length, 32);
  assert.equal(drawPart(uno, { id: "u", type: uno.type, x: 0, y: 0 }), drawBoard(uno));
  assert.match(CATALOG.find(d => d.type === "icebreaker")!.name, /v1\.0e layout/);
});

test("all top and bottom copper stays inside the real PCB outline", () => {
  for (const def of CATALOG.filter(d => d.style?.pcb)) {
    const pcb = def.style!.pcb!;
    for (const [side, paths] of [["top", pcb.tracks.top], ["bottom", pcb.tracks.bottom], ...Object.entries(pcb.tracks.inner)] as [string, [number, string][]][]) {
      assert.ok(paths.length);
      assert.equal(new Set(paths.map(t => t[0])).size, paths.length);
      for (const [width, path] of paths) {
        assert.ok(width > 0);
        for (const p of copperSamples(path)) {
          const outer = polygonDistance(p, pcb.outline);
          assert.ok(outer.inside || outer.distance < 0.015, `${def.type} ${side} track outside at ${p}`);
          assert.ok(outer.distance >= width / 2 - 0.015, `${def.type} ${side} copper stroke crosses edge at ${p}`);
          for (const cutout of pcb.cutouts) {
            const inner = polygonDistance(p, cutout);
            assert.ok(!inner.inside || inner.distance < 0.015, `${def.type} track in cutout at ${p}`);
          }
        }
      }
    }
  }
});

test("PCB rendering batches copper and draws every pin label above all component bodies", () => {
  for (const def of CATALOG.filter(d => d.style?.pcb)) {
    const pcb = def.style!.pcb!, drawing = drawBoard(def);
    const components = drawing.lastIndexOf('class="cv-onboard"'), labels = drawing.indexOf('data-pin-labels=""');
    assert.ok(labels > components);
    assert.equal((drawing.slice(labels).match(/<text /g) ?? []).length, def.pins.length);
    assert.match(drawing.slice(labels), /paint-order="stroke"/);
    assert.ok(drawing.indexOf('data-pcb-layer="bottom"') < drawing.indexOf('data-pcb-layer="top"'));
    assert.ok(drawing.indexOf('data-pcb-pads=""') < components);
    if (def.role === "avr") assert.match(drawing, /class="cv-smd-led" data-led="D13"/);
    for (const side of ["bottom", "top"] as const) {
      const group = drawing.split(`data-pcb-layer="${side}"`)[1].split('</g>')[0];
      assert.equal((group.match(/<path /g) ?? []).length, pcb.tracks[side].length);
    }
  }
});

test("dependency-free CAD parsers retain transformed pads, curved copper and footprint bodies", async () => {
  const converter = new URL("../tools/pcb-convert.mjs", import.meta.url);
  const { parseEagle, parseKicad, fitHeaders } = await import(converter.href);
  const fit = fitHeaders([[[0, 0], [2, 3]], [[2.54, 0], [2, 4]], [[0, 2.54], [1, 3]]]);
  assert.deepEqual(fit.matrix, [0, -1, 1, 0]); assert.deepEqual(fit.offset, [2, 3]); assert.equal(fit.error, 0);
  const eagle = parseEagle(`<eagle><drawing><board><plain><wire x1="0" y1="0" x2="10" y2="0" layer="20"/></plain><libraries><library name="lib"><packages><package name="p"><wire x1="-1" y1="-1" x2="1" y2="1" layer="21"/><smd name="1" x="1" y="0" dx="1" dy="2" layer="1"/></package></packages></library></libraries><elements><element name="R1" library="lib" package="p" value="10k" x="5" y="5" rot="MR90"/></elements><signals><signal name="n"><wire x1="1" y1="1" x2="3" y2="1" width=".2" layer="1" curve="90"/><via x="3" y="1" drill=".3" diameter=".6"/></signal></signals></board></drawing></eagle>`);
  assert.ok(Math.hypot(eagle.pads[0].at[0] - 5, eagle.pads[0].at[1] - 4) < 1e-9);
  assert.equal(eagle.pads[0].side, "bottom"); assert.equal(eagle.parts[0].value, "10k");
  assert.equal(eagle.tracks[0].sweep, 90); assert.equal(eagle.vias[0][2], 0.3);
  const kicad = parseKicad(`(kicad_pcb (footprint "pkg" (layer "F.Cu") (at 5 5 90) (property "Reference" "U1") (property "Value" "chip") (fp_line (start -1 -1) (end 1 1) (layer "F.Fab")) (pad "1" smd rect (at 1 0 90) (size 1 2) (layers "F.Cu"))) (segment (start 1 1) (end 2 1) (width .2) (layer "B.Cu")) (arc (start 1 1) (mid 2 0) (end 3 1) (width .2) (layer "F.Cu")) (via (at 2 2) (size .6)) (gr_line (start 0 0) (end 10 0) (layer "Edge.Cuts")))`);
  assert.ok(Math.hypot(kicad.pads[0].at[0] - 5, kicad.pads[0].at[1] - 4) < 1e-9);
  assert.equal(kicad.tracks.length, 2); assert.ok(Math.abs(kicad.tracks[1].r - 1) < 1e-9);
  assert.equal(kicad.edges.length, 1); assert.equal(kicad.parts[0].ref, "U1");
});
