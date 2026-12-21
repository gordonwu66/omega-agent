"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Client-side data loader for the static export: runs `loader` on mount and
 * whenever `deps` change, and exposes `reload()` for manual refreshes.
 * Errors resolve to `null` data so pages render their empty/unreachable state.
 *
 * `loading` is only true for an initial load / dep change — a manual `reload()`
 * keeps the previous `data` mounted while refetching (no flash on refresh).
 */
export function useResource<T>(
  loader: () => Promise<T | null>,
  deps: readonly unknown[],
): { data: T | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const key = JSON.stringify(deps);
  const loadedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (loadedKeyRef.current !== key) {
      loadedKeyRef.current = key;
      setLoading(true);
    }
    loaderRef
      .current()
      .then((next) => {
        if (!alive) return;
        setData(next);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setData(null);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, loading, reload };
}
