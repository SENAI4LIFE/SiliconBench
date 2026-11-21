import { getLang, t, addTranslations, type Lang } from "./i18n.ts";
export function runExtension() {
  (window as unknown as Record<string, unknown>).SiliconBenchI18n = { lang: getLang(), t, add: (lang: Lang, entries: Record<string, string>) => addTranslations(lang, entries) };
  const tpl = document.getElementById("siliconbench-extension") as HTMLScriptElement | null;
  if (!tpl || tpl.dataset.done) return;
  tpl.dataset.done = "1";
  const parsed = document.createElement("template");
  parsed.innerHTML = new TextDecoder().decode(Uint8Array.from(atob(tpl.textContent ?? ""), c => c.charCodeAt(0)));
  const frag = parsed.content;
  const scripts = [...frag.querySelectorAll("script")];
  scripts.forEach((s) => s.remove());
  document.body.appendChild(frag);
  for (const s of scripts) {
    const n = document.createElement("script");
    for (const at of [...s.attributes]) n.setAttribute(at.name, at.value);
    n.async = false;
    n.textContent = s.textContent;
    document.body.appendChild(n);
  }
}
