"use client";

import { useSyncExternalStore } from "react";

// Ticks every second, so a claim button enables the moment its window opens.
function subscribe(onChange: () => void) {
  const id = window.setInterval(onChange, 1_000);
  return () => window.clearInterval(id);
}

const getSnapshot = () => Math.floor(Date.now() / 1000);
const getServerSnapshot = () => null;

/** Unix seconds, updated every second in the browser; null on the server. */
export function useNowSecs(): number | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
