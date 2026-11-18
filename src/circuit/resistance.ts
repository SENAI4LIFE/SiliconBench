/** Four-band, two-significant-digit encoding, including gold/silver multipliers. */
export function resistanceBands(value: string): [number, number, number] | null {
  const m = /^([\d]+(?:\.\d+)?)\s*(k|M)?\s*(?:\u03a9|ohms?)?$/i.exec(value.trim());
  if (!m) return null;
  const ohms = Number(m[1]) * (m[2] === "k" || m[2] === "K" ? 1e3 : m[2] ? 1e6 : 1);
  if (!Number.isFinite(ohms) || ohms < 0.1 || ohms > 99e9) return null;
  let exp = Math.floor(Math.log10(ohms)) - 1, digits = Math.round(ohms / 10 ** exp);
  if (digits === 100) { digits = 10; exp++; }
  if (exp < -2 || exp > 9) return null;
  return [Math.floor(digits / 10), digits % 10, exp];
}
