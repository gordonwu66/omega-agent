declare global {
  interface Window {
    omegaDesktop?: { serverUrl?: string };
  }
}

/**
 * Omega server base URL, resolved at runtime so one static build works for
 * both the hosted web app and the Electron desktop app.
 *
 * Precedence: Electron preload injection → build-time default → localhost.
 */
export function getServerUrl(): string {
  if (typeof window !== "undefined") {
    const injected = window.omegaDesktop?.serverUrl;
    if (injected) return injected.replace(/\/+$/, "");
  }
  return (process.env.NEXT_PUBLIC_OMEGA_SERVER_URL ?? "http://localhost:8000").replace(/\/+$/, "");
}

/** Resolved once per page load (browser) / build (static prerender). */
export const SERVER_URL = getServerUrl();
