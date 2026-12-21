"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Separate receiving text from showing it: the stream appends deltas in uneven
 * bursts, and this reveals the backlog a little each animation frame. Text
 * that was already present on mount shows immediately (history never replays).
 */
const MIN_STEP = 3; // chars per 60Hz frame
const DIVISOR = 12; // show 1/DIVISOR of the backlog each frame
const JUMP_THRESHOLD = 500; // too far behind: snap to the end
const FRAME_MS = 1000 / 60;

export function useSmoothedText(text: string): string {
  const [shown, setShown] = useState(text);
  const target = useRef(text);
  const prevText = useRef(text);
  const revealed = useRef(text.length);
  const frame = useRef<number | null>(null);
  const lastTime = useRef(0);

  useEffect(() => {
    target.current = text;

    // Text was replaced rather than appended to: show it as is.
    if (!text.startsWith(prevText.current)) {
      prevText.current = text;
      revealed.current = text.length;
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      setShown(text);
      return;
    }
    prevText.current = text;
    revealed.current = Math.min(revealed.current, text.length);

    // If a loop is already running, it reads the new target itself.
    if (frame.current !== null || revealed.current === text.length) return;

    lastTime.current = 0;
    const tick = (now: number) => {
      const full = target.current;
      const backlog = full.length - revealed.current;
      if (backlog <= 0) {
        frame.current = null;
        return;
      }
      // Scale by elapsed time so 120Hz screens don't run twice as fast.
      const dt = lastTime.current ? Math.min(now - lastTime.current, 50) : FRAME_MS;
      lastTime.current = now;
      const scale = dt / FRAME_MS;

      let next =
        backlog > JUMP_THRESHOLD
          ? full.length
          : revealed.current +
            Math.max(
              Math.round(MIN_STEP * scale),
              Math.ceil((backlog / DIVISOR) * scale),
              1,
            );
      if (next > full.length) next = full.length;
      // Don't split a surrogate pair (emoji) in half.
      const code = full.charCodeAt(next);
      if (code >= 0xdc00 && code <= 0xdfff) next++;
      revealed.current = next;
      setShown(full.slice(0, next));
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [text]);

  // Stop the loop on unmount.
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );

  return text.startsWith(shown) ? shown : text;
}
