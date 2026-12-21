"use client";

import { useEffect, useState } from "react";

const SELECTED_KEY = "omega:folder";
const HISTORY_KEY = "omega:folder-history";
const MAX_HISTORY = 8;

function readSelected(): string | null {
  try {
    const raw = window.localStorage.getItem(SELECTED_KEY);
    return raw && raw.trim() ? raw : null;
  } catch {
    return null;
  }
}

function readHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string" && !!p.trim()) : [];
  } catch {
    return [];
  }
}

export interface FolderSelection {
  /** Selected working folder for the next chat; null → the server's default workspace. */
  folder: string | null;
  /** Folders the user has set before, most recent first. */
  savedFolders: string[];
  setFolder: (path: string | null) => void;
  removeFolder: (path: string) => void;
}

/**
 * The composer's folder picker, persisted in localStorage: the selected path
 * plus the recent folder list, the way desktop coding agents remember a
 * project folder.
 */
export function useFolder(): FolderSelection {
  const [folder, setFolderState] = useState<string | null>(null);
  const [savedFolders, setSavedFolders] = useState<string[]>([]);

  // Hydrate after mount — localStorage is client-only.
  useEffect(() => {
    setFolderState(readSelected());
    setSavedFolders(readHistory());
  }, []);

  function persist(nextFolder: string | null, nextHistory: string[]) {
    setFolderState(nextFolder);
    setSavedFolders(nextHistory);
    try {
      if (nextFolder) window.localStorage.setItem(SELECTED_KEY, nextFolder);
      else window.localStorage.removeItem(SELECTED_KEY);
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
    } catch {
      // storage unavailable: the pick still applies for this session
    }
  }

  return {
    folder,
    savedFolders,
    setFolder: (raw) => {
      const path = raw?.trim() ?? "";
      if (!path) {
        persist(null, savedFolders);
        return;
      }
      persist(path, [path, ...savedFolders.filter((p) => p !== path)].slice(0, MAX_HISTORY));
    },
    removeFolder: (path) => {
      persist(
        folder === path ? null : folder,
        savedFolders.filter((p) => p !== path),
      );
    },
  };
}
