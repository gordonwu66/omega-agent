"use client";

import { useCallback, useRef } from "react";

/**
 * Follow the bottom of a scroll container as content grows, but stop if the
 * user scrolls up to read. Attach to the scroll container, which must have a
 * single child wrapping the messages.
 */
const PIN_THRESHOLD_PX = 80;

export function useStickToBottom() {
  const cleanup = useRef<(() => void) | null>(null);

  const attach = useCallback((el: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!el) return;

    let pinned = true;
    // True while the next scroll event is the echo of our own scrollTop write.
    // Content can grow between the write and the event; without this, that
    // growth looks like the user scrolling up and permanently unpins us short
    // of the bottom.
    let programmatic = false;

    const toBottom = () => {
      const max = el.scrollHeight - el.clientHeight;
      if (el.scrollTop >= max - 1) return; // already at bottom: no scroll event
      programmatic = true;
      el.scrollTop = el.scrollHeight;
    };

    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (programmatic) {
        programmatic = false;
        if (distance <= PIN_THRESHOLD_PX) pinned = true;
        return;
      }
      pinned = distance <= PIN_THRESHOLD_PX;
    };

    // Any real user input cancels a pending echo so a deliberate scroll-up is
    // never swallowed.
    const onUserScrollIntent = () => {
      programmatic = false;
    };

    const observer = new ResizeObserver(() => {
      if (pinned) toBottom();
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onUserScrollIntent, { passive: true });
    el.addEventListener("touchstart", onUserScrollIntent, { passive: true });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    toBottom();
    cleanup.current = () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onUserScrollIntent);
      el.removeEventListener("touchstart", onUserScrollIntent);
      observer.disconnect();
    };
  }, []);

  return attach;
}
