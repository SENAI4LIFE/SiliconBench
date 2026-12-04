// Vite overrides this flag for viewer builds.
declare global { const __VIEWER_BUILD__: boolean; }
export const VIEWER_BUILD = typeof __VIEWER_BUILD__ !== "undefined" && __VIEWER_BUILD__;
