"use client";

import { useEffect, useState } from "react";
import { fetchReviews } from "@/lib/client-api";

/** Window event fired when the user has looked at the inbox; clears the sidebar dot. */
export const INBOX_SEEN_EVENT = "omega:inbox-seen";
const LAST_SEEN_KEY = "inboxLastSeenAt";

/** Stamp "the user has seen the inbox now" and notify the sidebar. */
export function markInboxSeen() {
  try {
    localStorage.setItem(LAST_SEEN_KEY, new Date().toISOString());
  } catch {
    // Storage unavailable — the dot simply stays until the next full load.
  }
  window.dispatchEvent(new Event(INBOX_SEEN_EVENT));
}

/**
 * True when a pending review arrived after the user last looked at /inbox.
 * Fetched once on mount (no polling); a successful inbox load clears it.
 */
export function useReviewUnread(): boolean {
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let lastSeen: string | null = null;
    try {
      lastSeen = localStorage.getItem(LAST_SEEN_KEY);
    } catch {
      // ignore
    }
    void fetchReviews({ status: "pending", limit: 1 }).then((page) => {
      const newest = page?.items[0];
      if (cancelled || !newest) return;
      setUnread(lastSeen == null || newest.run.createdAt > lastSeen);
    });
    const onSeen = () => setUnread(false);
    window.addEventListener(INBOX_SEEN_EVENT, onSeen);
    return () => {
      cancelled = true;
      window.removeEventListener(INBOX_SEEN_EVENT, onSeen);
    };
  }, []);

  return unread;
}
