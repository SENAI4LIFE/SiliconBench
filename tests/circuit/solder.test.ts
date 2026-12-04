import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLOYS, heatColor, MAX_MOLTEN, solderAt, timeTo, WETTING_MARGIN } from "../../src/circuit/solder.ts";

test("joint temperature rises toward the tip and sets the joint quality", () => {
  const early = solderAt(0.3, 350, "Sn63Pb37"), ok = solderAt(1.5, 350, "Sn63Pb37"), late = solderAt(4, 350, "Sn63Pb37");
  assert.ok(early.temp < 183 && early.quality === "cold" && !early.molten);
  assert.ok(ok.temp > 183 + WETTING_MARGIN && ok.quality === "good");
  assert.equal(late.quality, "bridge");
  assert.ok(late.temp < 350 && late.neighbour < late.temp);
});

test("lead-free solder needs longer or a hotter tip", () => {
  const wet = (alloy: "Sn63Pb37" | "SAC305", tip: number) => timeTo(ALLOYS[alloy].liquidus + WETTING_MARGIN, tip);
  assert.ok(wet("SAC305", 350) > wet("Sn63Pb37", 350));
  assert.ok(wet("SAC305", 400) < wet("SAC305", 350));
  assert.equal(solderAt(10, 250, "SAC305").quality, "cold", "a 250 °C tip never wets SAC305");
  assert.ok(timeTo(183, 350) + MAX_MOLTEN > wet("Sn63Pb37", 350), "there is a window for a good joint");
});

test("heat colours are valid rgb strings", () => {
  for (const v of [0, 25, 150, 183, 300, 500]) assert.match(heatColor(v), /^rgb\(\d+,\d+,\d+\)$/);
});
