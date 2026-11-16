export interface PinAssignment {
  port: string;
  bit: number | null;
}

export interface Constraints {
  pins: Record<string, PinAssignment>;
  top: string | null;
}

const VALUE = String.raw`(?:\{([^}]*)\}|"([^"]*)"|(\S+))`;

function target(raw: string): PinAssignment | null {
  const name = raw.trim().replace(/^"(.*)"$/, "$1").replace(/\\/g, "");
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[(\d+)\])?$/.exec(name);
  return m ? { port: m[1], bit: m[2] === undefined ? null : Number(m[2]) } : null;
}

export function parseQsf(text: string): Constraints {
  const pins: Record<string, PinAssignment> = {};
  let top: string | null = null;
  const location = new RegExp(String.raw`^set_location_assignment\s+(PIN_[A-Z0-9]+)\s+-to\s+` + VALUE);
  const topLevel = new RegExp(String.raw`^set_global_assignment\s+-name\s+TOP_LEVEL_ENTITY\s+` + VALUE);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = location.exec(line);
    if (m) {
      const t = target(m[2] ?? m[3] ?? m[4]);
      if (t) pins[m[1]] = t;
      continue;
    }
    const t = topLevel.exec(line);
    if (t) top = (t[1] ?? t[2] ?? t[3]).trim();
  }
  return { pins, top };
}

export function parseXdc(text: string): Constraints {
  const pins: Record<string, PinAssignment> = {};
  const re = /set_property\s+(?:-dict\s+\{[^}]*?PACKAGE_PIN\s+(\S+)[^}]*\}|PACKAGE_PIN\s+(\S+))\s+\[get_ports\s+(?:\{\s*([^}]+?)\s*\}|"([^"]+)"|([^\s\]]+))\s*\]/g;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "");
    for (const m of line.matchAll(re)) {
      const t = target(m[3] ?? m[4] ?? m[5]);
      if (t) pins[m[1] ?? m[2]] = t;
    }
  }
  return { pins, top: null };
}

export function parsePcf(text: string): Constraints {
  const pins: Record<string, PinAssignment> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const words = line.split(/\s+/);
    if (words[0] !== "set_io" || words.length < 3) continue;
    const t = target(words[words.length - 2]);
    if (t) pins[words[words.length - 1]] = t;
  }
  return { pins, top: null };
}

export function parseConstraints(name: string, text: string): Constraints {
  if (/\.xdc$/i.test(name)) return parseXdc(text);
  if (/\.pcf$/i.test(name)) return parsePcf(text);
  return parseQsf(text);
}
