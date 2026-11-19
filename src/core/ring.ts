/** Fixed-capacity O(1) append; ordering is materialized only for consumers. */
export class Ring<T> {
  private values: T[] = [];
  private start = 0;
  readonly capacity: number;
  constructor(capacity: number) { this.capacity = capacity; if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Invalid ring capacity"); }
  get length() { return this.values.length; }
  get last(): T | undefined { return this.values.length ? this.values[(this.start + this.values.length - 1) % this.capacity] : undefined; }
  push(value: T) { if (this.values.length < this.capacity) this.values.push(value); else { this.values[this.start] = value; this.start = (this.start + 1) % this.capacity; } }
  ordered(): T[] { return this.values.length < this.capacity || !this.start ? this.values.slice() : [...this.values.slice(this.start), ...this.values.slice(0, this.start)]; }
  keepLast() { const value = this.last; this.values = value === undefined ? [] : [value]; this.start = 0; }
}
