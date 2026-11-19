export const HISTORY_LIMITS = { entries: 60, bytes: 16 * 1024 * 1024 };
export function pushHistory(history: string[], snapshot: string): void {
  if (snapshot.length * 2 > HISTORY_LIMITS.bytes) { history.length = 0; return; }
  history.push(snapshot);
  let bytes = history.reduce((sum, entry) => sum + entry.length * 2, 0);
  while (history.length > HISTORY_LIMITS.entries || bytes > HISTORY_LIMITS.bytes) bytes -= history.shift()!.length * 2;
}
