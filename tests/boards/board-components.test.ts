import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG } from "../../src/circuit/catalog.ts";
import { BOARD_ASSEMBLIES, boardLabels, boardObstacles, boardLedState, boardButtonContacts, boardDCReport, type LabelBox } from "../../src/circuit/boards.ts";
import { emptyCircuit } from "../../src/circuit/model.ts";
import { buildNets } from "../../src/circuit/nets.ts";
import { evaluate } from "../../src/circuit/sim.ts";
import { solveDC } from "../../src/circuit/dc.ts";
import { t, getLang, setLang, translationIn } from "../../src/ui/i18n.ts";

// Independent schematic/BOM transcription for the represented module/revision.
// Optional NC resistors/capacitors and alternative modules are deliberately excluded.
// Pico J0/J2/TP1-TP6 are copper-only features explicitly marked NOT FITTED in its BOM.
const inventories: Record<string, { source: string; refs: string; bare?: string }> = {
  "raspberry-pi-pico": {
    source: "https://datasheets.raspberrypi.com/pico/RPi-Pico-R3-PUBLIC-20200119.zip",
    refs: "C1 C2 C3 C4 C5 C6 C7 C8 C9 C10 C11 C12 C13 C14 C15 C16 C17 C18 D1 D2 J0 J1 J2 L1 Q1 R1 R2 R3 R5 R6 R7 R8 R9 R10 R11 R12 R13 R14 SW1 TP1 TP2 TP3 TP4 TP5 TP6 U1 U2 U3 X1",
    bare: "J0 J2 TP1 TP2 TP3 TP4 TP5 TP6"
  },
  "stm32-blue-pill": {
    source: "https://stm32-base.org/assets/pdf/boards/original-schematic-STM32F103C8T6-Blue_Pill.pdf",
    refs: "C1 C2 C3 C4 C5 C6 C7 C8 C9 C10 C11 C12 C13 C14 C15 D1 D2 P1 P2 P3 P4 R1 R2 R3 R4 R5 R6 R9 R10 R11 REST U1 U2 U3 Y2 Y3"
  },
  "esp32-s3-devkitc-1": {
    source: "https://dl.espressif.com/dl/schematics/SCH_ESP32-S3-DevKitC-1_V1.1_20220413.pdf",
    refs: "C1 C2 C3 C6 C7 C8 C9 C10 C11 C12 D1 D2 D3 D4 D5 D6 D7 D8 D9 D10 J1 J2 J3 J4 Q1 Q2 R5 R7 R8 R9 R10 R11 R12 R13 R16 R17 R18 R19 R24 SW1 SW2 U2 U3 U4"
  },
  "esp32-c3-devkitm-1": {
    source: "https://dl.espressif.com/dl/schematics/SCH_ESP32-C3-DEVKITM-1_V1_20200915A.pdf",
    refs: "C1 C2 C6 C7 C8 C9 C10 C11 C12 D1 D2 D3 D4 D5 D6 J1 J2 J3 Q1 Q2 R1 R4 R5 R10 R11 R12 R16 R17 R18 R19 R20 R21 R22 SW1 SW2 U2 U3 U4"
  },
  "esp32-c6-devkitc-1": {
    source: "https://dl.espressif.com/dl/schematics/esp32-c6-devkitc-1-schematics_v1.2.pdf",
    refs: "C1 C2 C3 C6 C7 C8 C9 C10 C11 C12 D1 D2 D3 D4 D5 D6 D7 D8 D9 D10 D11 J1 J2 J3 J4 J5 R5 R6 R7 R8 R9 R10 R11 R12 R13 R15 R16 R17 R18 R19 R25 R26 R27 R28 R29 R30 SW1 SW2 U2 U3 U4 U6"
  },
  "esp32-devkitm-1": {
    source: "https://dl.espressif.com/dl/schematics/SCH_ESP32-DEVKITM-1_V1_20200910A.pdf",
    refs: "C1 C2 C6 C7 C8 C9 C10 C11 C12 D1 D2 D3 D4 D5 J1 J2 J3 Q1 Q2 R5 R10 R11 R12 R16 R18 R19 R21 R22 SW1 SW2 U2 U3 U4"
  },
  "esp32-s2-saola-1": {
    source: "https://dl.espressif.com/dl/schematics/ESP32-S2-SAOLA-1_V1.1_schematics.pdf",
    refs: "C17 C18 C19 C22 C23 C24 C25 C26 C27 C28 C29 C30 C31 D1 D2 D3 D4 D5 J1 J2 J3 Q1 Q2 R7 R18 R19 R23 R24 R28 R29 R30 R34 R35 R36 R38 R39 R40 R41 R42 SW1 SW2 U1 U4 U5 u6"
  },
  "esp32-devkitc-v4": {
    source: "https://dl.espressif.com/dl/schematics/esp32_devkitc_v4-sch.pdf",
    refs: "C1 C3 C9 C14 C15 C19 C20 C21 C22 D1 D2 D3 D4 D5 D6 J1 J2 J3 Q1 Q2 R2 R11 R17 R18 R21 R22 R24 R25 R26 SW1 SW2 U1 U2"
  }
};
const originalPins: Record<string, string> = {
  "raspberry-pi-pico": "P1,0.03937007874015752,7.133858267716535;P2,1.0393700787401574,7.133858267716535;P3,2.0393700787401574,7.133858267716535;P4,3.0393700787401574,7.133858267716535;P5,4.039370078740157,7.133858267716535;P6,5.039370078740157,7.133858267716535;P7,6.039370078740157,7.133858267716535;P8,7.039370078740157,7.133858267716535;P9,8.039370078740157,7.133858267716535;P10,9.039370078740157,7.133858267716535;P11,10.039370078740157,7.133858267716535;P12,11.039370078740157,7.133858267716535;P13,12.039370078740157,7.133858267716535;P14,13.039370078740157,7.133858267716535;P15,14.039370078740157,7.133858267716535;P16,15.039370078740157,7.133858267716535;P17,16.03937007874016,7.133858267716535;P18,17.03937007874016,7.133858267716535;P19,18.03937007874016,7.133858267716535;P20,19.03937007874016,7.133858267716535;P40,0.03937007874015752,0.13385826771653542;P39,1.0393700787401574,0.13385826771653542;P38,2.0393700787401574,0.13385826771653542;P37,3.0393700787401574,0.13385826771653542;P36,4.039370078740157,0.13385826771653542;P35,5.039370078740157,0.13385826771653542;P34,6.039370078740157,0.13385826771653542;P33,7.039370078740157,0.13385826771653542;P32,8.039370078740157,0.13385826771653542;P31,9.039370078740157,0.13385826771653542;P30,10.039370078740157,0.13385826771653542;P29,11.039370078740157,0.13385826771653542;P28,12.039370078740157,0.13385826771653542;P27,13.039370078740157,0.13385826771653542;P26,14.039370078740157,0.13385826771653542;P25,15.039370078740157,0.13385826771653542;P24,16.03937007874016,0.13385826771653542;P23,17.03937007874016,0.13385826771653542;P22,18.03937007874016,0.13385826771653542;P21,19.03937007874016,0.13385826771653542",
  "stm32-blue-pill": "H1_1,1,1;H1_2,2,1;H1_3,3,1;H1_4,4,1;H1_5,5,1;H1_6,6,1;H1_7,7,1;H1_8,8,1;H1_9,9,1;H1_10,10,1;H1_11,11,1;H1_12,12,1;H1_13,13,1;H1_14,14,1;H1_15,15,1;H1_16,16,1;H1_17,17,1;H1_18,18,1;H1_19,19,1;H1_20,20,1;H2_1,1,7;H2_2,2,7;H2_3,3,7;H2_4,4,7;H2_5,5,7;H2_6,6,7;H2_7,7,7;H2_8,8,7;H2_9,9,7;H2_10,10,7;H2_11,11,7;H2_12,12,7;H2_13,13,7;H2_14,14,7;H2_15,15,7;H2_16,16,7;H2_17,17,7;H2_18,18,7;H2_19,19,7;H2_20,20,7",
  "esp32-s3-devkitc-1": "J1_1,0,9;J1_2,1,9;J1_3,2,9;J1_4,3,9;J1_5,4,9;J1_6,5,9;J1_7,6,9;J1_8,7,9;J1_9,8,9;J1_10,9,9;J1_11,10,9;J1_12,11,9;J1_13,12,9;J1_14,13,9;J1_15,14,9;J1_16,15,9;J1_17,16,9;J1_18,17,9;J1_19,18,9;J1_20,19,9;J1_21,20,9;J1_22,21,9;J3_1,0,0;J3_2,1,0;J3_3,2,0;J3_4,3,0;J3_5,4,0;J3_6,5,0;J3_7,6,0;J3_8,7,0;J3_9,8,0;J3_10,9,0;J3_11,10,0;J3_12,11,0;J3_13,12,0;J3_14,13,0;J3_15,14,0;J3_16,15,0;J3_17,16,0;J3_18,17,0;J3_19,18,0;J3_20,19,0;J3_21,20,0;J3_22,21,0",
  "esp32-c3-devkitm-1": "J1_1,0,9;J1_2,1,9;J1_3,2,9;J1_4,3,9;J1_5,4,9;J1_6,5,9;J1_7,6,9;J1_8,7,9;J1_9,8,9;J1_10,9,9;J1_11,10,9;J1_12,11,9;J1_13,12,9;J1_14,13,9;J1_15,14,9;J3_1,0,0;J3_2,1,0;J3_3,2,0;J3_4,3,0;J3_5,4,0;J3_6,5,0;J3_7,6,0;J3_8,7,0;J3_9,8,0;J3_10,9,0;J3_11,10,0;J3_12,11,0;J3_13,12,0;J3_14,13,0;J3_15,14,0",
  "esp32-c6-devkitc-1": "J1_1,0,9;J1_2,1,9;J1_3,2,9;J1_4,3,9;J1_5,4,9;J1_6,5,9;J1_7,6,9;J1_8,7,9;J1_9,8,9;J1_10,9,9;J1_11,10,9;J1_12,11,9;J1_13,12,9;J1_14,13,9;J1_15,14,9;J1_16,15,9;J3_1,0,0;J3_2,1,0;J3_3,2,0;J3_4,3,0;J3_5,4,0;J3_6,5,0;J3_7,6,0;J3_8,7,0;J3_9,8,0;J3_10,9,0;J3_11,10,0;J3_12,11,0;J3_13,12,0;J3_14,13,0;J3_15,14,0;J3_16,15,0",
  "esp32-devkitm-1": "P1,0,9;P2,1,9;P3,2,9;P4,3,9;P5,4,9;P6,5,9;P7,6,9;P8,7,9;P9,8,9;P10,9,9;P11,10,9;P12,11,9;P13,12,9;P14,13,9;P15,14,9;P16,15,9;P17,16,9;P34,0,0;P33,1,0;P32,2,0;P31,3,0;P30,4,0;P29,5,0;P28,6,0;P27,7,0;P26,8,0;P25,9,0;P24,10,0;P23,11,0;P22,12,0;P21,13,0;P20,14,0;P19,15,0;P18,16,0",
  "esp32-s2-saola-1": "J2_1,0,10;J2_2,1,10;J2_3,2,10;J2_4,3,10;J2_5,4,10;J2_6,5,10;J2_7,6,10;J2_8,7,10;J2_9,8,10;J2_10,9,10;J2_11,10,10;J2_12,11,10;J2_13,12,10;J2_14,13,10;J2_15,14,10;J2_16,15,10;J2_17,16,10;J2_18,17,10;J2_19,18,10;J2_20,19,10;J2_21,20,10;J3_1,0,0;J3_2,1,0;J3_3,2,0;J3_4,3,0;J3_5,4,0;J3_6,5,0;J3_7,6,0;J3_8,7,0;J3_9,8,0;J3_10,9,0;J3_11,10,0;J3_12,11,0;J3_13,12,0;J3_14,13,0;J3_15,14,0;J3_16,15,0;J3_17,16,0;J3_18,17,0;J3_19,18,0;J3_20,19,0;J3_21,20,0",
  "esp32-devkitc-v4": "J2_1,19,1;J2_2,18,1;J2_3,17,1;J2_4,16,1;J2_5,15,1;J2_6,14,1;J2_7,13,1;J2_8,12,1;J2_9,11,1;J2_10,10,1;J2_11,9,1;J2_12,8,1;J2_13,7,1;J2_14,6,1;J2_15,5,1;J2_16,4,1;J2_17,3,1;J2_18,2,1;J2_19,1,1;J3_1,19,10;J3_2,18,10;J3_3,17,10;J3_4,16,10;J3_5,15,10;J3_6,14,10;J3_7,13,10;J3_8,12,10;J3_9,11,10;J3_10,10,10;J3_11,9,10;J3_12,8,10;J3_13,7,10;J3_14,6,10;J3_15,5,10;J3_16,4,10;J3_17,3,10;J3_18,2,10;J3_19,1,10"
};
const over = (a: LabelBox, b: LabelBox) => a[2] > 0 && a[3] > 0 && b[2] > 0 && b[3] > 0
  && a[0] < b[0] + b[2] - 1e-6 && b[0] < a[0] + a[2] - 1e-6
  && a[1] < b[1] + b[3] - 1e-6 && b[1] < a[1] + a[3] - 1e-6;

for (const [type, fixture] of Object.entries(inventories)) {
  const def = CATALOG.find(d => d.type === type)!;
  test(type + ": complete sourced assembly and saved pin compatibility", () => {
    const parts = def.style!.components!, pcb = def.style!.pcb;
    if (pcb) {
      // Boards built from official CAD: every fitted BOM designator has a CAD body; other footprints are bare.
      const fitted = new Set(BOARD_ASSEMBLIES[type].parts.filter(c => c.populated !== false).map(c => c.ref));
      for (const ref of fitted) {
        const c = parts.find(p => p.ref === ref);
        assert.ok(c && c.w > 0 && c.h > 0, ref + " fitted body from CAD");
        assert.equal(c!.source, pcb.source.url);
        assert.ok(c!.value && c!.detail, ref + " BOM metadata");
      }
      for (const c of parts.filter(c => !fitted.has(c.ref))) assert.ok(c.w === 0 && c.populated === false, c.ref + " not fitted");
      for (const p of def.pins) { const pad = pcb.pads[pcb.pinPads[p.id]] as unknown as number[]; assert.deepEqual([p.x, p.y], [pad[0], pad[1]], p.id); }
      return;
    }
    assert.equal(BOARD_ASSEMBLIES[type].bom ?? BOARD_ASSEMBLIES[type].source, fixture.source);
    assert.deepEqual(parts.map(c => c.ref).sort(), fixture.refs.split(" ").sort(), fixture.source);
    assert.equal(parts.length, new Set(parts.map(c => c.ref)).size);
    assert.equal(def.pins.map(p => [p.id, p.x, p.y].join(",")).join(";"), originalPins[type]);
    for (const c of parts) {
      assert.ok(c.source?.startsWith("https://"), c.ref + " source");
      assert.equal(c.source, BOARD_ASSEMBLIES[type].source);
      assert.ok(c.value && c.package && c.detail, c.ref + " BOM metadata");
      assert.ok(c.layoutSource?.startsWith("https://"), c.ref + " layout source");
      assert.doesNotMatch(c.detail, /approximate/i, c.ref);
    }
    if (fixture.bare) assert.deepEqual(parts.filter(c => c.populated === false).map(c => c.ref).sort(), fixture.bare.split(" ").sort());
  });
  test(type + ": bodies clear other bodies, leads, headers and holes", () => {
    const st = def.style!, parts = st.components!, obstacles = boardObstacles(def);
    // CAD-derived bodies are the manufacturer's own package outlines; their bounding boxes may legitimately touch.
    if (st.pcb) return;
    for (const c of parts) {
      const box: LabelBox = [c.x, c.y, c.w, c.h];
      for (const other of parts) if (other !== c) assert.ok(!over(box, [other.x, other.y, other.w, other.h]), c.ref + " / " + other.ref);
      for (const obstacle of obstacles.filter(o => o.kind !== "body" && (o.side ?? "top") === (c.side ?? "top"))) {
        assert.ok(!over(box, obstacle.box), c.ref + " / " + obstacle.kind);
      }
      for (const header of st.headers) assert.ok(!over(box, header), c.ref + " / header");
      for (const other of parts) if (other !== c && other.side === c.side) {
        for (const pad of other.pads ?? []) assert.ok(!over(box, pad), c.ref + " / " + other.ref + " copper");
      }
    }
  });
  test(type + ": all placed labels clear foreign bodies and other labels", () => {
    const labels = boardLabels(def), obstacles = boardObstacles(def);
    assert.equal(labels.filter(l => l.kind === "pin").length, def.pins.length);
    for (const [i, l] of labels.entries()) {
      for (const other of labels.slice(i + 1)) assert.ok(!over(l.box, other.box), l.id + " / " + other.id);
      for (const o of obstacles) {
        if (l.owner && o.id === l.owner && o.kind === "body") continue;
        assert.ok(!over(l.box, o.box), l.id + " / " + o.id);
      }
    }
  });
}


const pico2w = CATALOG.find(d => d.type === "raspberry-pi-pico-2-w")!;

test("Pico 2 W: official main header and SWD order, pitch and mounting holes", () => {
  const names = "GP0 GP1 GND GP2 GP3 GP4 GP5 GND GP6 GP7 GP8 GP9 GND GP10 GP11 GP12 GP13 GND GP14 GP15 GP16 GP17 GND GP18 GP19 GP20 GP21 GND GP22 RUN GP26 GP27 AGND GP28 ADC_VREF 3V3(OUT) 3V3_EN GND VSYS VBUS SWCLK GND SWDIO".split(" ");
  assert.equal(pico2w.name, "Raspberry Pi Pico 2 W");
  assert.deepEqual(pico2w.pins.map(p => p.label), names);
  assert.deepEqual(pico2w.pins.map(p => p.id), [...Array.from({ length: 40 }, (_, i) => `P${i + 1}`), "J2.1", "J2.2", "J2.3"]);
  assert.deepEqual([pico2w.w * 2.54, pico2w.h * 2.54], [51, 21]);
  const mm = (n: number) => Number(((n + 0.5) * 2.54).toFixed(4));
  const coordinates = pico2w.pins.map(p => [mm(p.x), mm(p.y)]);
  for (let i = 0; i < 20; i++) {
    const x = Number((1.37 + i * 2.54).toFixed(2));
    assert.deepEqual(coordinates[i], [x, 19.39]);
    assert.deepEqual(coordinates[39 - i], [x, 1.61]);
  }
  assert.deepEqual(coordinates.slice(40), [[31.2, 9.9159], [31.2, 7.3759], [31.2, 4.8359]]);
  assert.deepEqual(pico2w.style!.holes!.map(([x, y, r]) => [mm(x), mm(y), r * 2.54]), [
    [2, 4.8, 1.05], [2, 16.2, 1.05], [49, 4.8, 1.05], [49, 16.2, 1.05],
  ]);
  assert.deepEqual(pico2w.groups, [["P3", "P8", "P13", "P18", "P23", "P28", "P33", "P38", "J2.2"]]);
});

test("Pico 2 W: schematic inventory, citations, ratings and internal wireless LED", () => {
  const schematic = "https://datasheets.raspberrypi.com/picow/pico-2-w-schematic.pdf";
  const parts = pico2w.style!.components!;
  const refs = "ANT C1 C2 C4 C5 C6 C7 C8 C9 C10 C11 C12 C13 C14 C15 C16 C17 C18 C19 C20 C21 C22 C23 C24 C25 C26 C27 C28 C29 C30 C31 C32 C33 C34 C35 C36 C37 C38 C39 C40 C41 C100 C101 C102 C103 D1 D2 FB1 FB2 FL1 J0 J1 J2 L1 L2 L3 L4 MH1 MH2 Q1 R1 R2 R3 R5 R6 R7 R8 R9 R10 R11 R12 R13 R14 R17 R18 R19 R20 R21 R22 R23 R24 R25 R26 SH1 SW1 TP1 TP2 TP3 TP4 TP5 TP6 U1 U2 U3 U4 X1 X2".split(" ");
  assert.deepEqual(parts.map(c => c.ref).sort(), refs.sort());
  assert.deepEqual(parts.filter(c => c.populated === false).map(c => c.ref).sort(),
    "C36 C37 J0 J2 MH1 MH2 TP1 TP2 TP3 TP4 TP5 TP6".split(" "));
  assert.equal(BOARD_ASSEMBLIES[pico2w.type].source, schematic);
  for (const c of parts) {
    assert.ok(c.value && c.package && c.detail);
    assert.match(c.source!, /^https:\/\/[^/]*raspberrypi\.com\//);
    assert.match(c.layoutSource!, /pico-2-w-datasheet\.pdf#page=/);
  }
  const byRef = new Map(parts.map(c => [c.ref, c]));
  assert.equal(byRef.get("U3")?.value, "W25Q32RVXHJQ");
  assert.equal(byRef.get("U4")?.value, "CYW43439KUBG");
  assert.equal(byRef.get("U2")?.dc?.maxAmps, 0.3);
  assert.equal(byRef.get("D2")?.pin, "WL_GPIO0");
  assert.equal(boardLedState(pico2w, byRef.get("D2")!, () => 1, () => 3.3), null);
  assert.deepEqual(boardButtonContacts(pico2w, ["SW1"]), []);
  assert.equal(pico2w.simulation, "pinout only");
  assert.match(pico2w.run!, /RP2350 is not emulated/);
  for (const p of pico2w.pins) {
    assert.ok(p.detail && p.source?.startsWith("https://"), p.id);
    if (!/^GP\d+$/.test(p.label!)) continue;
    assert.match(p.source!, /rp2350-datasheet\.pdf/);
    assert.match(p.detail, /SPI[01].*UART[01].*I2C[01].*PWM\d+ [AB].*SIO, PIO0, PIO1, PIO2/);
  }
  assert.match(pico2w.pins.find(p => p.label === "GP12")!.detail!, /HSTX/);
  assert.match(pico2w.pins[30].detail!, /ADC0/);
  assert.match(pico2w.pins[31].detail!, /ADC1/);
  assert.match(pico2w.pins[33].detail!, /ADC2/);
  assert.match(pico2w.pins[38].detail!, /1\.8–5\.5 V/);
  assert.match(pico2w.pins[35].detail!, /below 300 mA/);
  assert.match(pico2w.note!, /2, 4, 8 or 12 mA.*100 mA.*5\.5 V.*IOVDD \+ 0\.3 V/);
});

test("Pico 2 W: drawn bodies and labels clear other parts and holes", () => {
  const obstacles = boardObstacles(pico2w);
  for (const body of obstacles.filter(o => o.kind === "body")) {
    for (const o of obstacles) {
      if (o === body || o.side === "bottom") continue;
      assert.ok(!over(body.box, o.box), `${body.id} / ${o.id ?? o.kind}`);
    }
  }
  const labels = boardLabels(pico2w);
  for (const [index, label] of labels.entries()) {
    for (const other of labels.slice(index + 1)) assert.ok(!over(label.box, other.box), `${label.id} / ${other.id}`);
    const owner = label.owner && obstacles.find(o => o.kind === "body" && o.id === label.owner);
    for (const o of obstacles) {
      if (o === owner || (o.side === "bottom" && owner && o.box[0] >= owner.box[0] && o.box[1] >= owner.box[1]
        && o.box[0] + o.box[2] <= owner.box[0] + owner.box[2] && o.box[1] + o.box[3] <= owner.box[1] + owner.box[3])) continue;
      assert.ok(!over(label.box, o.box), `${label.id} / ${o.id ?? o.kind}`);
    }
  }
});

test("Pico 2 W: Portuguese board, pin and component descriptions", () => {
  const strings = [pico2w.run!, pico2w.licence!, pico2w.note!, pico2w.simulation!, pico2w.source!.label,
    ...pico2w.docs!.map(d => d.label),
    ...pico2w.pins.filter(p => !/^GP\d+$/.test(p.label!)).map(p => p.detail!),
    ...pico2w.style!.components!.map(c => c.detail)];
  for (const s of new Set(strings)) assert.notEqual(translationIn(s, "pt"), s, s);
});

test("power and GPIO LEDs follow their actual rails, polarity and pin mappings", () => {
  for (const type of Object.keys(inventories)) {
    const def = CATALOG.find(d => d.type === type)!;
    for (const c of def.style!.components!.filter(c => c.kind === "led")) {
      if (c.power) {
        assert.equal(boardLedState(def, c, () => null, () => 0), false, type + c.ref);
        assert.equal(boardLedState(def, c, () => null, () => 3.3), true, type + c.ref);
        assert.equal(boardLedState(def, c, () => null, () => null), null, type + c.ref);
      } else if (type !== "raspberry-pi-pico") {
        assert.ok(c.pin, type + c.ref);
        assert.equal(boardLedState(def, c, () => 1, () => 3.3), !c.activeLow, type + c.ref);
        assert.equal(boardLedState(def, c, () => 0, () => 3.3), !!c.activeLow, type + c.ref);
      } else assert.equal(c.pin, "GP25");
    }
  }
});

test("BOOT and RESET contacts ground the schematic signal without changing saved circuits", () => {
  for (const type of Object.keys(inventories).filter(type => type !== "raspberry-pi-pico")) {
    const def = CATALOG.find(d => d.type === type)!;
    const doc = emptyCircuit(); doc.parts.push({ id: "b", type, x: 0, y: 0 });
    for (const c of def.style!.components!.filter(c => c.control)) {
      const contacts = boardButtonContacts(def, [c.ref]);
      assert.equal(contacts.length, 1, type + c.ref);
      const [signal, ground] = contacts[0];
      assert.equal(def.pins.find(p => p.id === ground)?.power, 0);
      const pressed = { ...doc, wires: [{ id: "contact", a: "b:" + signal, b: "b:" + ground }] };
      assert.equal(evaluate(pressed, buildNets(pressed)).level("b:" + signal), 0);
      assert.equal(doc.wires.length, 0);
    }
  }
});

test("DC report attributes modelled rail current to the regulator and keeps USB consumption unknown", () => {
  const type = "esp32-c3-devkitm-1", def = CATALOG.find(d => d.type === type)!;
  const doc = emptyCircuit();
  doc.parts.push({ id: "b", type, x: 0, y: 0 }, { id: "r", type: "resistor", x: 40, y: 0, props: { value: "100" } });
  doc.wires.push({ id: "a", a: "b:J1_2", b: "r:1" }, { id: "k", a: "b:J1_1", b: "r:2" });
  const nets = buildNets(doc), dc = solveDC(doc, nets);
  const reports = boardDCReport(def, pin => dc.branchCurrents["b:" + pin], pin => dc.nodeVoltages[nets.net("b:" + pin)]);
  const regulator = reports.find(r => r.ref === "U2")!, bridge = reports.find(r => r.ref === "U3")!;
  assert.ok(regulator.modelledAmps! > .032 && regulator.modelledAmps! < .034);
  assert.equal(regulator.maxAmps, .8);
  assert.equal(bridge.modelledAmps, null);
  assert.deepEqual(bridge.supplyRange, [3, 3.6]);
  assert.equal(regulator.source, "https://www.sg-micro.com/product/SGM2212");
  assert.ok(bridge.source.includes("silabs.com"));
});

test("fitted strapping pulls identify their designator, resistance and schematic", () => {
  for (const [type, label, ref] of [["esp32-c3-devkitm-1", "8", "R20"], ["esp32-c6-devkitc-1", "8", "R6"]]) {
    const def = CATALOG.find(d => d.type === type)!;
    const pin = def.pins.find(p => p.label === label)!;
    assert.equal(pin.pull?.ref, ref); assert.equal(pin.pull?.ohms, 10000); assert.equal(pin.pull?.to, 1);
    assert.equal(pin.pull?.source, inventories[type].source);
    assert.ok(pin.detail?.includes(ref));
  }
});

test("all sourced component descriptions and pin details have Portuguese translations", () => {
  const language = getLang();
  try {
    setLang("pt");
    for (const type of Object.keys(inventories)) {
      const def = CATALOG.find(d => d.type === type)!;
      for (const c of def.style!.components!) assert.notEqual(t(c.detail), c.detail, type + c.ref);
      for (const pin of def.pins) if (pin.detail) assert.notEqual(t(pin.detail), pin.detail, type + pin.id);
    }
  } finally { setLang(language); }
});


test("C3 fitted pull-up is on GPIO8 and a released enable button returns high", () => {
  const def=CATALOG.find(d=>d.type==="esp32-c3-devkitm-1")!;
  assert.equal(def.pins.find(p=>p.label==="9")!.pull,undefined);
  const doc=emptyCircuit(); doc.parts.push({id:"b",type:def.type,x:0,y:0});
  const reset=def.pins.find(p=>p.label==="RST")!;
  assert.equal(evaluate(doc,buildNets(doc)).level("b:"+reset.id),1);
  const dc=solveDC(doc,buildNets(doc));
  assert.ok(Math.abs(dc.nodeVoltages[buildNets(doc).net("b:"+reset.id)]!-3.3)<1e-6);
  const [signal,ground]=boardButtonContacts(def,["SW2"])[0];
  doc.wires.push({id:"contact",a:"b:"+signal,b:"b:"+ground});
  const nets=buildNets(doc), pressed=solveDC(doc,nets);
  assert.equal(pressed.nodeVoltages[nets.net("b:"+signal)],0);
  assert.ok(Math.abs(pressed.branchCurrents["b.R5"]!+.00033)<1e-6,"10k pull-up current follows the schematic");
});

test("each header strip and its tooltip cover the pins of that connector", () => {
  for (const def of CATALOG.filter(d => d.style?.components?.some(c => c.headerIndex !== undefined))) {
    for (const c of def.style!.components!.filter(c => c.headerIndex !== undefined)) {
      const [x, y, w, h] = def.style!.headers[c.headerIndex!];
      const pins = def.pins.filter(p => p.x > x && p.x < x + w && p.y > y && p.y < y + h);
      assert.ok(pins.length > 0, `${def.type} ${c.ref}`);
      if (/^J\d+_/.test(pins[0].id)) assert.ok(pins.every(p => p.id.startsWith(c.ref + "_")), `${def.type} ${c.ref}`);
      else assert.ok(Math.abs(y + h / 2 - c.y) < 0.6, `${def.type} ${c.ref}`);
    }
  }
});

test("regulator diagnostics preserve the published device ratings",()=>{
  const v4=CATALOG.find(d=>d.type==="esp32-devkitc-v4")!;
  assert.equal(v4.style!.components!.find(c=>c.ref==="U2")!.dc!.maxAmps,1);
  for(const type of ["esp32-s3-devkitc-1","esp32-c3-devkitm-1","esp32-c6-devkitc-1","esp32-devkitm-1","esp32-s2-saola-1"]){
    const d=CATALOG.find(d=>d.type===type)!;
    assert.equal(d.style!.components!.find(c=>c.kind==="regulator")!.dc!.maxAmps,.8);
  }
});
