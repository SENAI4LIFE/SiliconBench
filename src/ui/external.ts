type TauriInternals = { invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> };

/** In the desktop app, opens https links in the system browser instead of the app window. */
export function routeExternalLinks() {
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!tauri) return;
  document.addEventListener("click", (e) => {
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || e.defaultPrevented) return;
    let url: URL;
    try { url = new URL(a.href, location.href); } catch { return; }
    if (url.protocol !== "https:" || url.origin === location.origin) return;
    e.preventDefault();
    tauri.invoke("plugin:opener|open_url", { url: url.href }).catch((err) => console.error("Could not open", url.href, err));
  }, true);
}
