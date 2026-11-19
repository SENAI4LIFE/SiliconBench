/** Decimal clock/time values stay rational until the final display coordinate. */
export function ratio(value: number | string): [bigint, bigint] {
  const text = String(value);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) || !Number.isFinite(Number(text))) throw new Error("Invalid time");
  const [mantissa, power = "0"] = text.toLowerCase().split("e"), [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(power) - decimal.length;
  if (Math.abs(exponent) > 1000) throw new Error("Invalid time");
  return [BigInt(whole + decimal) * 10n ** BigInt(Math.max(0, exponent)), 10n ** BigInt(Math.max(0, -exponent))];
}

export function fraction(numerator: bigint, denominator: bigint): number {
  return Number(numerator / denominator) + Number(numerator % denominator) / Number(denominator);
}

export function decimalCycles(seconds: string, hz: number): number {
  const [sn, sd] = ratio(seconds), [hn, hd] = ratio(hz);
  return fraction(sn * hn, sd * hd);
}
