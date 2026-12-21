"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Page } from "@omega/contracts";

/**
 * Cursor-paged list loader: fetches the first page on mount and whenever
 * `deps` change (filters/search), and appends the next page on `loadMore()`.
 * Errors resolve to `unreachable: true` so pages render their empty state.
 */
export function usePagedList<T, P extends Page<T> = Page<T>>(
  fetcher: (cursor: string | null) => Promise<P | null>,
  deps: readonly unknown[],
): {
  items: T[];
  /** Latest page response (carries extra fields like facets); null when unreachable. */
  data: P | null;
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  unreachable: boolean;
  reload: () => void;
  loadMore: () => void;
} {
  const [items, setItems] = useState<T[]>([]);
  const [data, setData] = useState<P | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const [tick, setTick] = useState(0);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const cursorRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const key = JSON.stringify(deps);
  const loadedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (loadedKeyRef.current !== key) {
      loadedKeyRef.current = key;
      setLoading(true);
    }
    cursorRef.current = null;
    fetcherRef
      .current(null)
      .then((page) => {
        if (!alive) return;
        if (!page) {
          setUnreachable(true);
          setItems([]);
          setData(null);
          setNextCursor(null);
        } else {
          setUnreachable(false);
          setItems(page.items);
          setData(page);
          cursorRef.current = page.nextCursor;
          setNextCursor(page.nextCursor);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setUnreachable(true);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  const loadMore = useCallback(() => {
    const cursor = cursorRef.current;
    if (!cursor) return;
    setLoadingMore(true);
    fetcherRef
      .current(cursor)
      .then((page) => {
        if (!mountedRef.current || !page) return;
        setItems((prev) => [...prev, ...page.items]);
        setData(page);
        cursorRef.current = page.nextCursor;
        setNextCursor(page.nextCursor);
      })
      .catch(() => undefined)
      .finally(() => {
        if (mountedRef.current) setLoadingMore(false);
      });
  }, []);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  return { items, data, nextCursor, loading, loadingMore, unreachable, reload, loadMore };
}
