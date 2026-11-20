// Replaced by Vite; source-level tests and the normal app retain editing support.
declare global { const __VIEWER_BUILD__: boolean; }
export const VIEWER_BUILD = typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__;
