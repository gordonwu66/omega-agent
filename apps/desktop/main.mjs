import { app, BrowserWindow, net, protocol, shell } from "electron";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const iconPath = path.join(__dirname, "assets", "icon.png");

// Development launches the Electron binary directly, so set the menu bar and
// Dock name explicitly instead of inheriting "Electron" from the executable.
app.setName("Omega");

// The static @omega/web export is served from a custom scheme so absolute
// asset paths (/_next/...) and client-side routing work exactly as on the web.
const SCHEME = "omega";
const HOST = "app";
const APP_URL = `${SCHEME}://${HOST}/`;

/** Set to e.g. http://localhost:3000 to run against `pnpm dev` instead of the built export. */
const devUrl = process.env.OMEGA_DEV_URL;
/** Omega server the UI talks to; injected into the renderer via preload. */
const serverUrl = process.env.OMEGA_SERVER_URL ?? "http://localhost:8000";
const outDir = app.isPackaged ? path.join(app.getAppPath(), "out") : path.resolve(__dirname, "../web/out");

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

function resolveOutFile(requestUrl) {
  const { pathname } = new URL(requestUrl);
  const rel = path.normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, "");
  const candidate = path.join(outDir, rel);
  if (candidate !== outDir && !candidate.startsWith(outDir + path.sep)) return null;
  return pathname.endsWith("/") ? path.join(candidate, "index.html") : candidate;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 800,
    minHeight: 480,
    title: "Omega",
    icon: iconPath,
    backgroundColor: "#0a0a0a",
    // Frameless: the UI's own top-left controls double as the title bar.
    // macOS overlays the traffic lights on the sidebar; Windows/Linux keep
    // native window controls as an overlay in the top-right corner.
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 13 } }
      : {
          titleBarStyle: "hidden",
          titleBarOverlay: { color: "#090909", symbolColor: "#a1a1a1", height: 40 },
        }),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--omega-server-url=${serverUrl}`],
    },
  });

  // Links with target=_blank (e.g. raw event log) open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  void win.loadURL(devUrl ?? APP_URL);
}

app.whenReady().then(() => {
  // Unpackaged Electron otherwise shows its own icon in the macOS Dock.
  if (!app.isPackaged) app.dock?.setIcon(iconPath);

  if (!devUrl) {
    protocol.handle(SCHEME, (request) => {
      const file = resolveOutFile(request.url);
      if (!file) return new Response("Not found", { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    });
  }

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
