import type { ReactNode } from "react";

/** One labelled field of a settings card, with its hint and the "(已改动)" mark. */
export function SettingsRow({ label, hint, changed, children }: { label: string; hint?: string; changed: boolean; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[6rem_1fr] items-start gap-x-3 gap-y-1 text-sm">
      <span className="pt-2 text-neutral-600 dark:text-neutral-400">{label}</span>
      <span className="flex flex-col gap-1">
        {children}
        {(hint || changed) && (
          <span className="text-xs text-neutral-500">
            {changed && <span className="mr-2 text-amber-600">(已改动)</span>}
            {hint}
          </span>
        )}
      </span>
    </label>
  );
}
