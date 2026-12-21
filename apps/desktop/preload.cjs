const { contextBridge } = require("electron");

const PREFIX = "--omega-server-url=";
const arg = process.argv.find((a) => a.startsWith(PREFIX));
const serverUrl = arg ? arg.slice(PREFIX.length) : "http://localhost:8000";

// Read by apps/web/lib/server-url.ts to override the build-time default.
contextBridge.exposeInMainWorld("omegaDesktop", { serverUrl });

// Lets the web CSS drop the native title bar and lay content out around the
// overlaid traffic lights / window controls (see app/globals.css).
window.addEventListener("DOMContentLoaded", () => {
  document.documentElement.classList.add("desktop", `desktop-${process.platform}`);
});
