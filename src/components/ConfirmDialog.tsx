"use client";

import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useT } from "@/components/I18nProvider";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export type ConfirmOptions = {
  /** What is about to happen, as a statement or question naming the thing affected. */
  title: string;
  /** The consequence: what is lost, what is not affected. */
  description?: string;
  /** The action itself ("删除简历"), never a bare "确定". */
  confirmLabel: string;
  /** What staying means ("保留", "继续编辑"). */
  cancelLabel?: string;
  destructive?: boolean;
};

type Ask = (options: ConfirmOptions | typeof UNSAVED_CONFIRM) => Promise<boolean>;

const ConfirmContext = createContext<Ask>(() => Promise.resolve(false));

/**
 * The app's replacement for window.confirm: `await confirm({...})` resolves true when the user
 * picks the action and false when they cancel or dismiss the dialog.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const [open, setOpen] = useState(false);
  const resolver = useRef<((value: boolean) => void) | null>(null);

  const settle = useCallback((value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setOpen(false);
  }, []);

  const ask = useCallback<Ask>((next) => {
    // A second question while one is open answers the first with "no".
    resolver.current?.(false);
    setOptions(next === UNSAVED_CONFIRM
      ? { title: t("common.unsaved.title"), description: t("common.unsaved.description"), confirmLabel: t("common.unsaved.confirm"), cancelLabel: t("common.unsaved.cancel") }
      : next);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, [t]);

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <AlertDialog open={open} onOpenChange={(next) => { if (!next) settle(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{options?.title}</AlertDialogTitle>
            {options?.description && <AlertDialogDescription>{options.description}</AlertDialogDescription>}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settle(false)}>{options?.cancelLabel ?? t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant={options?.destructive ? "destructive" : "default"} onClick={() => settle(true)}>
              {options?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Ask {
  return useContext(ConfirmContext);
}

/** The question asked before leaving a page that has unsaved edits. */
/** Pass to `confirm` to ask whether to leave with unsaved changes; the dialog words it in the interface language. */
export const UNSAVED_CONFIRM = "unsaved" as const;
