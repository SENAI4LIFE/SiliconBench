const bridgeAddresses = new Map<string, string>();
for (const key of ["avr-bridge", "esp32-bridge", "ghdl-bridge"]) { try { localStorage.removeItem("siliconbench:" + key); } catch { } }
export const bridgeAddress = {
  get: (key: string): string | null => bridgeAddresses.get(key) ?? null,
  set: (key: string, value: string) => { bridgeAddresses.set(key, value); }
};
