"use client";

import { useSyncExternalStore } from "react";
import { BlackHole } from "@/art/pieces/black-hole";
import { Galaxy } from "@/art/pieces/galaxy";
import { SaturnMono } from "@/art/pieces/saturn-mono";
import { cn } from "@/lib/utils";

const animations = [
  { id: "saturn", name: "Saturn", Piece: SaturnMono },
  { id: "black-hole", name: "Black Hole", Piece: BlackHole },
  { id: "galaxy", name: "Galaxy", Piece: Galaxy },
] as const;

type Animation = (typeof animations)[number];
const storageKey = "omega:welcome-animation";
let sessionChoice: Animation | undefined;

function readAnimation() {
  if (sessionChoice) return sessionChoice;
  try {
    const id = window.localStorage.getItem(storageKey);
    return animations.find((animation) => animation.id === id) ?? animations[0];
  } catch {
    return animations[0];
  }
}

function chooseAnimation(animation: Animation) {
  try {
    window.localStorage.setItem(storageKey, animation.id);
    sessionChoice = undefined;
  } catch {
    // Keep the choice across client-side navigation when storage is blocked.
    sessionChoice = animation;
  }
  window.dispatchEvent(new Event(storageKey));
}

function subscribe(notify: () => void) {
  // Native storage events only fire in other tabs.
  window.addEventListener("storage", notify);
  window.addEventListener(storageKey, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(storageKey, notify);
  };
}

function useWelcomeAnimation() {
  return useSyncExternalStore(subscribe, readAnimation, () => animations[0]);
}

export function WelcomeAnimation() {
  const { Piece } = useWelcomeAnimation();
  return (
    <div className="w-full max-w-[308px]">
      <Piece cell={6} style={{ aspectRatio: "308 / 179", height: "auto" }} />
    </div>
  );
}

export function WelcomeAnimationPicker() {
  const selected = useWelcomeAnimation();
  return (
    <fieldset className="@container min-w-0">
      <legend className="sr-only">Chat welcome animation</legend>
      <div className="grid gap-2 @md:grid-cols-3">
        {animations.map((animation) => {
          const { id, name, Piece } = animation;
          const checked = selected.id === id;
          return (
            <label
              key={id}
              className={cn(
                "flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border bg-black p-3 text-xs transition-colors @md:flex-col-reverse",
                "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-card",
                checked
                  ? "border-foreground text-foreground"
                  : "border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground",
              )}
            >
              <span className="flex shrink-0 items-center gap-2">
                <input
                  type="radio"
                  name="welcome-animation"
                  value={id}
                  checked={checked}
                  onChange={() => chooseAnimation(animation)}
                  className="accent-foreground"
                />
                {name}
              </span>
              <div className="w-1/2 min-w-0 max-w-44 @md:w-full" aria-hidden="true">
                <Piece cell={4} style={{ aspectRatio: "308 / 179", height: "auto" }} />
              </div>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
