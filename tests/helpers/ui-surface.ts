/** Minimal event surface used by circuit interaction tests. */
export class EditorSurface extends EventTarget {
  dataset: Record<string, string> = {}; hidden = false; innerHTML = ""; textContent = "";
  style = {}; classList = { add() {}, remove() {}, toggle() {} };
  setAttribute() {} focus() {} setPointerCapture() {} closest(_selector: string): unknown { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 500, height: 400 }; }
  emit(type: string, data: Record<string, unknown>) { const event = new Event(type, { cancelable: true }); Object.assign(event, data); this.dispatchEvent(event); }
}

/** Query the emitted markup instead of inventing nodes for absent controls. */
export class MarkupSurface {
  innerHTML = "";
  fields = new Map<string, MarkupSurface>();
  classList = { add() {}, remove() {}, toggle() {} };
  hidden = false; textContent = "";
  onclick?: () => void;
  onchange?: () => void;
  querySelector(selector: string): MarkupSurface | null {
    const attr = /^\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]$/.exec(selector);
    const tag = [...this.innerHTML.matchAll(/<[\w-]+\b[^>]*>/g)].find(([text]) => {
      if (attr) return new RegExp(`\\b${attr[1]}(?:\\s|=|>)`).test(text) && (attr[2] === undefined || text.includes(`${attr[1]}="${attr[2]}"`));
      if (selector.startsWith(".")) return new RegExp(`class="[^"]*\\b${selector.slice(1)}\\b`).test(text);
      return text.startsWith(`<${selector} `) || text === `<${selector}>`;
    });
    if (!tag) return null;
    if (!this.fields.has(selector)) this.fields.set(selector, new MarkupSurface());
    return this.fields.get(selector)!;
  }
  querySelectorAll(_selector: string) { return []; }
}
