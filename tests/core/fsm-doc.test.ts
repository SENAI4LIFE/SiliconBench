import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDocs } from "../../src/core/docs.ts";

const fsm = (extra: Record<string, unknown> = {}) => [{ id: "fsm", title: "FSM", blocks: [{ type: "fsm", port: "LEDR", lsb: 5, width: 4,
  states: [{ code: 0, name: "ESPERA", x: 80, y: 60 }, { code: 1, name: "ENCHER", x: 300, y: 60 }],
  transitions: [{ from: 0, to: 1, label: "KEY1", set: [["sw", 2, 1]], press: ["key", 1] }, { from: 1, to: 0, label: "KEY0", press: ["key", 0], bend: 30 }], ...extra }] }];

test("fsm doc blocks validate states, transitions and their board actions", () => {
  assert.equal(validateDocs(fsm())[0].blocks[0].type, "fsm");
  for (const [extra, message] of [
    [{ port: "" }, /fsm needs a port/],
    [{ width: 17 }, /width 1 to 16/],
    [{ states: [{ code: 0, name: "A", x: 0, y: 0 }, { code: 0, name: "B", x: 0, y: 0 }] }, /unique code/],
    [{ transitions: [{ from: 0, to: 2, label: "x" }] }, /known state codes/],
    [{ transitions: [{ from: 0, to: 0, label: "x" }] }, /two different/],
    [{ transitions: [{ from: 0, to: 1, label: "x", set: [["sw", 0, 2]] }] }, /set must be/],
    [{ transitions: [{ from: 0, to: 1, label: "x", press: ["key"] }] }, /press must be/]
  ] as const) assert.throws(() => validateDocs(fsm(extra)), message);
});
