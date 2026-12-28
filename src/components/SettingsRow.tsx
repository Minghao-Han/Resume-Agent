import type { ReactNode } from "react";
import { cn } from "cn";
import { useT } from "@/components/I18nProvider";

type Props = {
  label: string;
  /** Shown under the field while it has no error. */
  hint?: ReactNode;
  /** "warning" is for soft attention (something still to fill in); real errors go in `error`. */
  hintTone?: "muted" | "warning";
  /** Why the value will be refused; replaces the hint, in the destructive colour. */
  error?: string;
  changed: boolean;
  className?: string;
  children: ReactNode;
};

/**
 * One labelled field of a settings card, with its hint or error and the "changed" mark.
 * The whole row is a <label>, so the text is tied to the input inside it without an id.
 */
export function SettingsRow({ label, hint, hintTone = "muted", error, changed, className, children }: Props) {
  const t = useT();
  return (
    <label className={cn("block space-y-2 text-sm", className)}>
      <span className="flex items-center gap-2 leading-none font-medium">
        {label}
        {changed && <span className="text-xs font-normal text-warning">{t("settings.changed")}</span>}
      </span>
      {children}
      {error ? (
        <span className="block text-xs text-destructive" role="alert">{error}</span>
      ) : hint ? (
        <span className={cn("block text-xs", hintTone === "warning" ? "text-warning" : "text-muted-foreground")}>{hint}</span>
      ) : null}
    </label>
  );
}
