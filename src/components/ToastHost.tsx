"use client";

import { Toaster } from "@/components/ui/sonner";
import { useIsDarkMode } from "@/lib/useIsDarkMode";

/** Renders the app's toasts; components raise them with sonner's `toast`. */
export function ToastHost() {
  const dark = useIsDarkMode();
  return <Toaster position="top-center" theme={dark ? "dark" : "light"} />;
}
