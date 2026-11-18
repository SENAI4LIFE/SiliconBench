import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG, fpgaTemplate, GPIO_HEADER } from "../src/circuit/catalog.ts";
import { emptyCircuit, pinWorld, readCircuit, type CircuitDoc } from "../src/circuit/model.ts";
import { buildNets } from "../src/circuit/nets.ts";
import { evaluate } from "../src/circuit/sim.ts";

const doc = (parts: CircuitDoc["parts"], wires: CircuitDoc["wires"] = [], joints: CircuitDoc["joints"] = []): CircuitDoc => ({ ...emptyCircuit(), parts, wires, joints });

test("catalog parts have unique pin ids and pins inside their outline", () => {
  for (const d of CATALOG) {
    const ids = new Set(d.pins.map((p) => p.id));
    assert.equal(ids.size, d.pins.length, d.type);
    for (const p of d.pins) assert.ok(p.x >= 0 && p.y >= 0 && p.x < d.w && p.y < d.h, `${d.type} ${p.id}`);
    for (const g of d.groups ?? []) for (const id of g) assert.ok(ids.has(id), `${d.type} group ${id}`);
  }
  assert.equal(GPIO_HEADER.filter((n) => n.startsWith("GPIO")).length, 36);
  assert.equal(CATALOG.find((d) => d.type === "breadboard-full")!.pins.length, 630 + 4 * 53);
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
  assert.equal(pin("arduino-mega-2560", "D53").x, 38);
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
      const edge = c.kind === "usb" || c.kind === "jack" ? 1.6 : 0.01;
      assert.ok(c.x >= -0.5 - edge && c.y >= -0.5 - edge && c.x + c.w <= d.w - 0.5 + edge && c.y + c.h <= d.h - 0.5 + edge, `${d.type} ${c.ref} outside`);
      for (const hd of st.headers) assert.ok(!over(r, hd), `${d.type} ${c.ref} on a header`);
      const drawn = [c.x, c.y, c.w, c.h + (c.kind === "led" || c.kind === "button" ? 0.7 : 0)];
      for (const band of bands) assert.ok(!over(drawn, band.rect), `${d.type} ${c.ref} covers the label of pin ${band.pin}`);
      comps.slice(i + 1).forEach((o) => assert.ok(!over(r, [o.x, o.y, o.w, o.h]), `${d.type} ${c.ref} overlaps ${o.ref}`));
      assert.ok(c.ref && c.name && c.detail, `${d.type} component text`);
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
  const types = ["arduino-nano", "arduino-mega-2560", "raspberry-pi-pico", "stm32-blue-pill", "icebreaker", "esp32-s3-devkitc-1", "esp32-c3-devkitm-1", "esp32-c6-devkitc-1", "esp32-devkitm-1", "esp32-s2-saola-1"];
  for (const type of types) {
    const d = CATALOG.find((d) => d.type === type)!;
    assert.ok(d.style!.outline!.length >= 4, type);
    assert.ok(d.style!.silk!.length > 0, type);
    assert.ok(["glossy", "matte"].includes(d.style!.finish!), type);
  }
  assert.deepEqual(CATALOG.find((d) => d.type === "arduino-nano")!.style!.holes, []);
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
