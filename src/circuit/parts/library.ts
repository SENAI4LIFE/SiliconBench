import type { PartDef, PinDef } from "../catalog.ts";

const source = (url: string) => ({ label: "Datasheet", url });
export const APPROXIMATE = "Leads sit on the 0.1 in grid; exact dimensions are in the cited package drawing.";
export const MODULE_NOTE = "Headers on the 0.1 in grid; pin labels name the header signals. Behaviour is not modelled.";
export const LCD_NOTE = "80 × 36 mm module with a simulated HD44780 controller: 4-bit or 8-bit parallel bus, reads, busy flag and custom characters. Text shows when VDD − VO exceeds 3 V and reaches full contrast at 4.5 V. The backlight lights with 3 V or more from A to K.";
const base = (type: string, name: string, family: string, pins: PinDef[], w: number, h: number, url: string, simulated = false): PartDef => ({
  type, name, family, pins, w, h, category: "components", role: "component", simulation: simulated ? "simulated" : "placement only", source: source(url), note: APPROXIMATE
});
export function dipPins(labels: string[], spacing = 3): PinDef[] {
  const n = labels.length / 2;
  return labels.map((label, i) => ({ id: String(i + 1), number: String(i + 1), label, x: i < n ? i : labels.length - i - 1, y: i < n ? spacing : 0 }));
}
const inline = (labels: string[], pitch = 1): PinDef[] => labels.map((label, i) => ({ id: String(i + 1), number: String(i + 1), label, x: i * pitch, y: 1 }));
const dip = (type: string, labels: string[], url: string): PartDef => ({ ...base(type, type.toUpperCase(), "Logic", dipPins(labels).map(pin => ({ ...pin, kind: pin.label === "VCC" ? "power" : pin.label === "GND" ? "ground" : "passive" })), labels.length / 2, 4, url, true), role: "logic", logic: type, ratings: type==="cd4511"?{packageWatts:.5}:{outputAmps:type==="74hc595"?.035:.025,packageAmps:type==="74hc595"?.070:.050}, supply: [String(labels.indexOf("VCC") + 1), String(labels.indexOf("GND") + 1)] });
const ti = (name: string) => `https://www.ti.com/lit/ds/symlink/${name}.pdf`;
const gates = ["74hc00", "74hc08", "74hc32", "74hc86"].map(type => dip(type, ["1A", "1B", "1Y", "2A", "2B", "2Y", "GND", "3Y", "3A", "3B", "4Y", "4A", "4B", "VCC"], ti(`sn${type}`)));
const logic: PartDef[] = [
  ...gates,
  dip("74hc02", ["1Y", "1A", "1B", "2Y", "2A", "2B", "GND", "3A", "3B", "3Y", "4A", "4B", "4Y", "VCC"], ti("sn74hc02")),
  dip("74hc04", ["1A", "1Y", "2A", "2Y", "3A", "3Y", "GND", "4Y", "4A", "5Y", "5A", "6Y", "6A", "VCC"], ti("sn74hc04")),
  dip("74hc74", ["/1CLR", "1D", "1CLK", "/1PRE", "1Q", "/1Q", "GND", "/2Q", "2Q", "/2PRE", "2CLK", "2D", "/2CLR", "VCC"], ti("sn74hc74")),
  dip("74hc138", ["A", "B", "C", "/G2A", "/G2B", "G1", "/Y7", "GND", "/Y6", "/Y5", "/Y4", "/Y3", "/Y2", "/Y1", "/Y0", "VCC"], ti("sn74hc138")),
  dip("74hc161", ["/CLR", "CLK", "A", "B", "C", "D", "ENP", "GND", "/LOAD", "ENT", "QD", "QC", "QB", "QA", "RCO", "VCC"], ti("sn74hc161")),
  dip("74hc165", ["/PL", "CP", "D4", "D5", "D6", "D7", "/Q7", "GND", "Q7", "DS", "D0", "D1", "D2", "D3", "CE", "VCC"], "https://assets.nexperia.com/documents/data-sheet/74HC_HCT165.pdf"),
  dip("74hc595", ["QB", "QC", "QD", "QE", "QF", "QG", "QH", "GND", "QH'", "/SRCLR", "SRCLK", "RCLK", "/OE", "SER", "QA", "VCC"], ti("sn74hc595")),
  dip("cd4511", ["B", "C", "/LT", "/BI", "LE", "D", "A", "GND", "e", "d", "c", "b", "a", "g", "f", "VCC"], ti("cd4511b"))
];
const indicators: PartDef[] = [];
for (const common of ["cathode", "anode"] as const) {
  const rgb = base(`rgb-led-${common}`, `RGB LED (common ${common})`, "Indicators", inline(["R", "COM", "B", "G"]), 4, 3, "https://www.kingbrightusa.com/images/catalog/SPEC/WP154A4SUREQBFZGC.pdf", true);
  rgb.role = "indicator";
  rgb.diodes = ["R", "G", "B"].map((key, i) => ({ key, a: common === "cathode" ? ["1", "4", "3"][i] : "2", k: common === "cathode" ? "2" : ["1", "4", "3"][i], color: ["red", "green", "blue"][i],maxAmps:key==="G"?.025:.030,maxWatts:key==="R"?(common==="anode"?.084:.075):key==="G"?.1025:.120 }));
  if (common === "anode") rgb.source = source("https://www.kingbrightusa.com/images/catalog/SPEC/WP154A4SEJ3VBDZGW-CA.pdf");
  indicators.push(rgb);
  const labels = ["e", "d", "dp", "c", "g", "D4", "b", "D3", "D2", "f", "a", "D1"];
  const display = base(`seg7-4-${common}`, `4-digit display (common ${common})`, "Indicators", dipPins(labels, 6).map(pin => ({ ...pin, x: pin.x + 7 })), 20, 8, `https://www.kingbrightusa.com/images/catalog/SPEC/${common === "cathode" ? "CC56-12EWA" : "CA56-12EWA"}.pdf`, true);
  display.role = "indicator";
  display.diodes = Array.from({ length: 4 }, (_, i) => ["a", "b", "c", "d", "e", "f", "g", "dp"].map(s => { const seg = String(labels.indexOf(s) + 1), com = String(labels.indexOf(`D${i + 1}`) + 1); return { key: `${i + 1}.${s}`, a: common === "cathode" ? seg : com, k: common === "cathode" ? com : seg,maxAmps:.030,maxWatts:.075 }; })).flat();
  indicators.push(display);
}
const bar = base("led-bar-10", "LED bar graph (10 segments)", "Indicators", dipPins([...Array.from({ length: 10 }, (_, i) => `A${i + 1}`), ...Array.from({ length: 10 }, (_, i) => `K${10 - i}`)], 3), 10, 4, "https://www.kingbrightusa.com/images/catalog/SPEC/DC10EWA.pdf", true);
bar.role = "indicator"; bar.diodes = Array.from({ length: 10 }, (_, i) => ({ key: String(i + 1), a: String(i + 1), k: String(20 - i),maxAmps:.030,maxWatts:.075 }));
indicators.push(bar);
const matrixLabels = ["R5", "R7", "C2", "C3", "R8", "C5", "R6", "R3", "R1", "C4", "C6", "R4", "C1", "R2", "C7", "C8"];
const matrix = base("led-matrix-8x8", "8×8 LED matrix (1088AS)", "Indicators", dipPins(matrixLabels, 9).map(pin => ({ ...pin, x: pin.x + 3, y: pin.y + 2 })), 13, 13, "https://www.makerslab.it/wp-content/uploads/datascheet/1088AS_datasheet.pdf", true);
matrix.role = "indicator"; matrix.diodes = Array.from({ length: 64 }, (_, i) => ({ key: `${Math.floor(i / 8) + 1}.${i % 8 + 1}`, a: String(matrixLabels.indexOf(`C${i % 8 + 1}`) + 1), k: String(matrixLabels.indexOf(`R${Math.floor(i / 8) + 1}`) + 1) }));
indicators.push(matrix);

const contacts: PartDef[] = [];
for (const n of [4, 8]) contacts.push({ ...base(`dip-switch-${n}`, `DIP switch (${n})`, "Switches", dipPins(Array.from({ length: n * 2 }, (_, i) => String(i + 1))), n, 4, "https://www.ckswitches.com/media/1353/bpa.pdf", true), role: "contacts", contacts: "dip", props: { switches: { label: "Switch bits", kind: "text", default: "0".repeat(n) } } });
for (const n of [2, 3]) contacts.push({ ...base(`jumper-${n}`, `Removable shunt (${n} pins)`, "Connectors", inline(Array.from({ length: n }, (_, i) => String(i + 1))), n, 2, "https://cdn.harwin.com/pdfs/M20-999.pdf", true), role: "contacts", contacts: "shunt", props: { shunt: { label: "Shunt", kind: "select", options: n === 3 ? ["1-2", "2-3", "removed"] : ["1-2", "removed"], default: "1-2" } } });
contacts.push({ ...base("keypad-4x4", "4×4 matrix keypad", "Switches", inline(["R1", "R2", "R3", "R4", "C1", "C2", "C3", "C4"]), 9, 9, "https://cdn.sparkfun.com/assets/f/f/a/5/0/DS-16038.pdf", true), role: "contacts", contacts: "keypad", props: { key: { label: "Key", kind: "select", options: ["released", ...Array.from({ length: 16 }, (_, i) => String(i + 1))], default: "released" } } });
contacts.push({ ...base("rotary-encoder", "Rotary encoder with push button", "Switches", [{ id: "1", label: "A", x: 1, y: 4 }, { id: "2", label: "C", x: 2, y: 4 }, { id: "3", label: "B", x: 3, y: 4 }, { id: "4", label: "SW1", x: 1, y: 0 }, { id: "5", label: "SW2", x: 3, y: 0 }], 6, 5, "https://tech.alpsalpine.com/e/products/pdf/encoder/incremental/ec11/ec11.pdf", true), role: "contacts", contacts: "encoder", props: { phase: { label: "Quadrature phase", kind: "select", options: ["0", "1", "2", "3"], default: "0" }, push: { label: "Push", kind: "select", options: ["released", "pressed"], default: "released" } } });
contacts.push({ ...base("tactile-switch", "Tactile switch", "Switches", [{ id: "1", x: 0, y: 0 }, { id: "2", x: 0, y: 2 }, { id: "3", x: 3, y: 0 }, { id: "4", x: 3, y: 2 }], 4, 3, "https://omronfs.omron.com/en_US/ecb/products/pdf/en-b3f.pdf", true), role: "button", groups: [["1", "2"], ["3", "4"]] });
contacts.push({ ...base("toggle-switch", "Toggle switch (SPDT)", "Switches", [{ id: "1", number: "1", label: "1", x: 0, y: 1 }, { id: "C", number: "2", label: "2 (COM)", x: 1, y: 1 }, { id: "2", number: "3", label: "3", x: 2, y: 1 }], 3, 3, "https://www.ckswitches.com/media/1422/7000.pdf", true), role: "switch" });

const connectors: PartDef[] = [];
for (const rows of [1, 2]) for (let n = 1; n <= 20; n++) for (const female of [false, true]) {
  const pins = Array.from({ length: n * rows }, (_, i) => ({ id: String(i + 1), number: String(i + 1), x: Math.floor(i / rows), y: i % rows }));
  connectors.push(base(`${female ? "socket" : "header"}-${rows}x${n}`, `${female ? "Female socket" : "Pin header"} ${rows}×${n}`, "Connectors", pins, n, rows, female ? "https://suddendocs.samtec.com/catalog_english/ssw.pdf" : "https://suddendocs.samtec.com/catalog_english/tsw.pdf", true));
}
for (let n = 2; n <= 6; n++) connectors.push(base(`jst-xh-${n}`, `JST-XH (${n} pins)`, "Connectors", inline(Array.from({ length: n }, (_, i) => String(i + 1))), n, 3, "https://www.jst-mfg.com/product/pdf/eng/eXH.pdf"));
for (const n of [2, 3]) connectors.push(base(`screw-terminal-${n}`, `Screw terminal 5 mm (${n} pins)`, "Connectors", inline(Array.from({ length: n }, (_, i) => String(i + 1)), 2), n * 2, 4, "https://www.cuidevices.com/product/resource/tb001-500.pdf"));
connectors.push(base("idc-2x5", "IDC ribbon header 2×5", "Connectors", Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), x: Math.floor(i / 2), y: i % 2 })), 6, 3, "https://suddendocs.samtec.com/catalog_english/tst.pdf"));
const networks = ["up", "down"].map(direction => ({ ...base(`resistor-network-${direction}`, `Pull-${direction} resistor network (SIP-9)`, "Passives", inline(["COM", ...Array.from({ length: 8 }, (_, i) => `R${i + 1}`)]), 9, 2, "https://www.bourns.com/docs/product-datasheets/4600x.pdf", true), role: "network" as const, ratings:{resistorWatts:.20,packageWatts:1.13}, resistors: Array.from({ length: 8 }, (_, i): [string, string] => ["1", String(i + 2)]), props: { value: { label: "Value", kind: "text" as const, default: "10k" } } }));

const passiveSpecs: [string, string, string[], string][] = [
  ["potentiometer", "Potentiometer", ["CCW", "W", "CW"], "https://www.bourns.com/docs/product-datasheets/3386.pdf"],
  ["ldr", "LDR", ["1", "2"], "https://cdn.sparkfun.com/datasheets/Sensors/LightImaging/SEN-09088.pdf"],
  ["ceramic-capacitor", "Ceramic capacitor", ["1", "2"], "https://www.vishay.com/docs/45171/kseries.pdf"],
  ["inductor", "Inductor", ["1", "2"], "https://www.bourns.com/docs/product-datasheets/rlb.pdf"],
  ["crystal-hc49", "Crystal (HC-49)", ["1", "2"], "https://abracon.com/Resonators/abls.pdf"],
  ["1n4148", "1N4148 diode", ["K", "A"], "https://www.vishay.com/docs/81857/1n4148.pdf"],
  ["1n4007", "1N4007 diode", ["K", "A"], "https://www.vishay.com/docs/88503/1n4001.pdf"],
  ["zener", "Zener diode (BZX55)", ["K", "A"], "https://www.vishay.com/docs/85604/bzx55.pdf"],
  ["bc547", "BC547 NPN", ["C", "B", "E"], "https://www.onsemi.com/pdf/datasheet/bc546-d.pdf"],
  ["2n2222", "2N2222A NPN (TO-18)", ["E", "B", "C"], "https://www.st.com/resource/en/datasheet/2n2222a.pdf"],
  ["bc557", "BC557 PNP", ["C", "B", "E"], "https://www.onsemi.com/pdf/datasheet/bc556b-d.pdf"],
  ["irlz44n", "IRLZ44N MOSFET", ["G", "D", "S"], "https://www.infineon.com/dgdl/irlz44npbf.pdf?fileId=5546d462533600a40153567217c32725"],
  ["lm7805", "LM7805 regulator", ["IN", "GND", "OUT"], ti("lm340")],
  ["ams1117", "AMS1117 regulator (SOT-223)", ["GND/ADJ", "OUT", "IN", "OUT tab"], "http://www.advanced-monolithic.com/pdf/ds1117.pdf"],
  ["buzzer", "Buzzer", ["+", "-"], "https://www.cuidevices.com/product/resource/cem-1203-42.pdf"],
  ["dc-motor", "DC motor", ["+", "-"], "https://www.pololu.com/file/0J1487/pololu-micro-metal-gearmotors.pdf"]
];
const passives = passiveSpecs.map(([type, name, labels, url]) => base(type, name, "Passives", inline(labels), Math.max(labels.length, 3), 3, url));
for (const p of passives) {
  if (["1n4148", "1n4007", "zener", "bc547", "2n2222", "bc557", "irlz44n"].includes(p.type)) p.family = "Semiconductors";
  if (["lm7805", "ams1117"].includes(p.type)) p.family = "Analog ICs";
  if (["buzzer", "dc-motor"].includes(p.type)) p.family = "Modules";
}
for (const type of ["ldr", "ceramic-capacitor", "crystal-hc49", "inductor", "1n4148", "1n4007", "zener"]) {
  const part = passives.find(p => p.type === type)!, pitch = ["1n4148", "1n4007", "zener", "inductor"].includes(type) ? 3 : 2;
  part.pins[1].x = pitch; part.w = Math.max(part.w, pitch + 1);
}
const pot = passives.find(p => p.type === "potentiometer")!;
Object.assign(pot, { simulation: "simulated", divider: true, resistors: [["1", "2"], ["2", "3"]], ratings: { resistorWatts: 0.5, packageWatts: 0.5 },
  props: { value: { label: "Value", kind: "text", default: "10k" }, position: { label: "Wiper (% from CCW)", kind: "range", range: [0, 100], default: "50" } } });
const ams = passives.find(p => p.type === "ams1117")!;
ams.w = 3; ams.h = 4; ams.pins = [{ id: "1", number: "1", label: "GND/ADJ", x: 0, y: 3 }, { id: "2", number: "2", label: "OUT", x: 1, y: 3 }, { id: "3", number: "3", label: "IN", x: 2, y: 3 }, { id: "tab", number: "2 (tab)", label: "OUT", x: 1, y: 0 }]; ams.groups = [["2", "tab"]];
passives.push({ ...base("ne555", "NE555 timer", "Analog ICs", dipPins(["GND", "TRIG", "OUT", "RESET", "CTRL", "THRES", "DISCH", "VCC"]), 4, 4, ti("ne555")) });
passives.push({ ...base("lm358", "LM358 amplifier", "Analog ICs", dipPins(["OUT1", "IN1-", "IN1+", "GND", "IN2+", "IN2-", "OUT2", "VCC"]), 4, 4, ti("lm358")) });

const moduleSpecs: [string, string, string[], string][] = [
  ["relay-module", "Relay module", ["VCC", "GND", "IN", "NC", "COM", "NO"], "https://www.handsontec.com/dataspecs/relay/1Ch-relay.pdf"],
  ["sg90", "SG90 servo", ["GND", "5V", "PWM"], "https://static.rapidonline.com/pdf/37-1330t.pdf"],
  ["28byj-48", "28BYJ-48 stepper", ["A1", "B1", "A2", "B2", "COM"], "https://www.mouser.com/datasheet/2/758/28BYJ-48-5V-501759.pdf"],
  ["lcd-16x2", "Continental LCD 1602 (16×2)", ["VSS", "VDD", "VO", "RS", "RW", "E", "D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7", "A", "K"], "https://continental.sg/product/lcd-1602/"],
  ["oled-ssd1306", "SSD1306 P1 4-pin I2C OLED", ["GND", "VCC", "SCL", "SDA"], "https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf"],
  ["dht22", "DHT22", ["VDD", "DATA", "NC", "GND"], "https://cdn-shop.adafruit.com/datasheets/Digital+humidity+and+temperature+sensor+AM2302.pdf"],
  ["hc-sr04", "HC-SR04 ultrasonic sensor", ["VCC", "TRIG", "ECHO", "GND"], "https://cdn.sparkfun.com/datasheets/Sensors/Proximity/HCSR04.pdf"],
  ["hc-sr501", "HC-SR501 PIR", ["VCC", "OUT", "GND"], "https://static.rapidonline.com/pdf/74-1108_v2.pdf"],
  ["vs1838b", "VS1838B IR receiver", ["OUT", "GND", "VCC"], "https://www.mouser.com/datasheet/2/757/infrared-15273.pdf"],
  ["microsd-module", "microSD module", ["CS", "SCK", "MOSI", "MISO", "VCC", "GND"], "https://cdn-shop.adafruit.com/datasheets/TS_1260.pdf"],
  ["usb-b-breakout", "USB-B breakout", ["VBUS", "D-", "D+", "GND", "SHIELD"], "https://www.assmann-wsw.com/fileadmin/datasheets/ASSMANN_AU-Y1006-2.pdf"],
  ["usb-c-breakout", "USB-C breakout", ["GND", "VBUS", "CC1", "CC2", "D-", "D+", "SBU1", "SBU2", "SHIELD"], "https://www.usb.org/document-library/usb-type-cr-cable-and-connector-specification-release-24"],
  ["dc-barrel-jack", "DC barrel jack", ["TIP", "SLEEVE", "SWITCH"], "https://www.cuidevices.com/product/resource/pj-102a.pdf"]
];
const connector = (name: string, labels: string[], ids: string[], x: number, y: number, dx = 1, dy = 0): PinDef[] =>
  labels.map((label, i) => ({ id: ids[i], number: `${name}.${i + 1}`, label, x: x + i * dx, y: y + i * dy }));
const relay = base("relay-srd", "Songle SRD-05VDC-SL-C (SPDT)", "Modules", [
  { id: "1", label: "COIL1", x: 1, y: 1 }, { id: "2", label: "COIL2", x: 1, y: 5 },
  { id: "3", label: "COM", x: 0, y: 3 }, { id: "4", label: "NC", x: 6, y: 1 }, { id: "5", label: "NO", x: 6, y: 5 }
], 8, 7, "https://www.songlerelay.com/upload/8670/srd-t73-relay-290486.pdf");
relay.note = `${APPROXIMATE} Top view, coil at left; Form C changeover contacts at right. Placement only.`;
relay.physical = { unit: "mm", body: [19.1, 15.5], pad: [1.6, 1.6], pins: [
  { id: "1", x: 3.4, y: 1.75 }, { id: "2", x: 3.4, y: 13.75 }, { id: "3", x: 1.4, y: 7.75 },
  { id: "4", x: 15.6, y: 1.75 }, { id: "5", x: 15.6, y: 13.75 }
] };
const modules: PartDef[] = [
  ...moduleSpecs.map(([type, name, labels, url]) => ({ ...base(type, name, "Modules", inline(labels), Math.max(labels.length, 6), 6, url), note: MODULE_NOTE })),
  relay,
  { ...base("l298n-module", "Handson MDU-1049 L298N driver", "Modules", [
    ...connector("PWR", ["5V", "GND", "12V"], ["3", "2", "1"], 1, 1, 0, 2),
    ...connector("CTRL", ["ENA", "IN1", "IN2", "IN3", "IN4", "ENB"], ["4", "5", "6", "7", "8", "9"], 1, 8, 0, 1),
    ...connector("MOTOR_A", ["OUT1", "OUT2"], ["10", "11"], 7, 1, 2),
    ...connector("MOTOR_B", ["OUT3", "OUT4"], ["12", "13"], 7, 15, 2)
  ], 17, 17, "https://www.handsontec.com/dataspecs/module/L298N%20Motor%20Driver.pdf"),
    note: `${MODULE_NOTE} MDU-1049 top view: power and control at left, motor A at top, motor B at bottom. Enable and regulator jumper mates are omitted; configure jumpers on the physical board.` },
  { ...base("uln2003-board", "Hadex M513 ULN2003 stepper board", "Modules", [
    ...connector("IN", ["IN1", "IN2", "IN3", "IN4", "IN5", "IN6", "IN7"], ["1", "2", "3", "4", "12", "13", "14"], 1, 2, 0, 1),
    ...connector("PWR", ["GND", "VCC"], ["5", "6"], 3, 11),
    ...connector("MOTOR", ["A1", "B1", "A2", "B2", "COM"], ["7", "8", "9", "10", "11"], 8, 1)
  ], 14, 13, "https://www.hadex.cz/spec/m513.pdf"),
    note: `${MODULE_NOTE} M513 top view: input header at left, power at bottom, keyed motor socket at top. IN1–IN4 are used for the motor; IN5–IN7 are spare. Motor power isolation jumper is omitted.` },
  { ...base("ds3231-module", "Adafruit DS3231 breakout (original)", "Modules", [
    // Preserve saved signal IDs across header layouts.
    ...["VIN", "GND", "SCL", "SDA", "VBAT", "32K", "SQW", "RST"].map((label, i) => ({
      id: ["5", "6", "3", "4", "7", "1", "2", "8"][i], number: String(i + 1), label, x: i, y: 1
    }))
  ], 9, 6, "https://www.mouser.com/datasheet/2/737/adafruit_ds3231_precision_rtc_breakout-1396544.pdf"), note: MODULE_NOTE }
];
{
  // Typical SSD1306 I²C modules use 4.7 kΩ pull-ups.
  const oled = modules.find(p => p.type === "oled-ssd1306")!, pullup = { ohms: 4700, to: 1 as const, ref: "module SCL/SDA pull-up", source: "https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf" };
  const view = { label: "Side", kind: "select" as const, options: ["Front", "Back"], default: "Front" };
  const colour = { label: "Panel colour", kind: "select" as const, options: ["White", "Blue", "Yellow/Blue"], default: "White" };
  // Typical 0.96 in OLEDs have a 0.17 mm pitch. Yellow/blue panels use yellow for rows 0–15.
  oled.w = 10; oled.h = 11; oled.simulation = "simulated"; oled.props = { colour, view };
  oled.pins = oled.pins.map((pin, i) => ({ ...pin, x: 3 + i, y: 0, ...(pin.label === "SCL" || pin.label === "SDA" ? { pull: pullup } : pin.label === "GND" ? { kind: "ground" as const } : pin.label === "VCC" ? { kind: "power" as const } : {}) }));
  oled.note = "0.96 in module; back side carries a 662K 3.3 V LDO, 4.7 kOhm pull-ups and address-select pads. Simulated SSD1306 at I2C 0x3C (TWI or bit-banged); lights with VCC > 3 V and the charge pump on. No scrolling, contrast or reads.";
  // Common 0.96 in SPI pinout: GND VCC D0=SCLK D1=SDIN RES DC CS, with an RC pull-up on RES.
  modules.push({ ...oled, type: "oled-ssd1306-spi", name: "SSD1306 7-pin SPI OLED", w: 11, h: 11, source: { ...oled.source!, url: "https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf" },
    pins: ["GND", "VCC", "D0", "D1", "RES", "DC", "CS"].map((label, i) => ({ id: String(i + 1), number: String(i + 1), label, x: 2 + i, y: 0,
      ...(label === "GND" ? { kind: "ground" as const } : label === "VCC" ? { kind: "power" as const } : label === "RES" ? { pull: { ...pullup, ohms: 10000, ref: "module RES pull-up" } } : {}) })),
    note: "Board as the 4-pin module. Simulated SSD1306 in 4-wire SPI (mode 0 or 3, MSB first, up to 10 MHz): hardware SPI on D13/D11 or bit-banged pins, D/C# and CS# on any pin, RES# low resets. Lights with VCC > 3 V and the charge pump on." });
  // Waveshare OLED pinout: VCC GND DIN CLK CS DC RST. Onboard boost supplies 13 V.
  const rgb = (type: string, name: string, w: number, h: number, url: string, note: string): PartDef => ({ ...oled, type, name, w, h, props: { view }, source: { ...oled.source!, url, label: "Controller datasheet" },
    pins: ["VCC", "GND", "DIN", "CLK", "CS", "DC", "RST"].map((label, i) => ({ id: String(i + 1), number: String(i + 1), label, x: (w - 7) / 2 + i, y: 0,
      ...(label === "GND" ? { kind: "ground" as const } : label === "VCC" ? { kind: "power" as const } : label === "RST" ? { pull: { ...pullup, ohms: 10000, ref: "module RST pull-up" } } : {}) })), note });
  modules.push(rgb("oled-ssd1331", "SSD1331 0.95 in 96×64 RGB OLED", 11, 11, "https://cdn-shop.adafruit.com/datasheets/SSD1331_1.2.pdf",
    "SSD1331, 96 x 64 pixels, 65k colours (also 256), 20.14 x 13.42 mm active area. Simulated in 4-wire SPI (all command arguments with D/C# low), including the line, rectangle, copy, dim and clear acceleration commands."));
  modules.push(rgb("oled-ssd1351", "SSD1351 1.5 in 128×128 RGB OLED", 15, 17, "https://download.mikroe.com/documents/datasheets/ssd1351-revision-1.3.pdf",
    "SSD1351, 128 x 128 pixels, 65k or 262k colours, 26.88 mm square active area (1.5 in diagonal). Simulated in 4-wire SPI: 15h/75h window, 5Ch RAM write, A0h remap and colour depth, start line, offset, display modes and the FDh lock."));
}
{
  const lcd = modules.find(p => p.type === "lcd-16x2")!;
  lcd.simulation = "simulated";
  lcd.props = { colour: { label: "Panel colour", kind: "select", options: ["Blue", "Yellow-green"], default: "Blue" } };
  lcd.pins = lcd.pins.map(pin => pin.label === "VSS" ? { ...pin, kind: "ground" } : pin.label === "VDD" ? { ...pin, kind: "power" } : pin);
  lcd.note = LCD_NOTE;
}
export const PROFESSIONAL_PARTS: PartDef[] = [...logic, ...indicators, ...contacts, ...connectors, ...networks, ...passives, ...modules];
