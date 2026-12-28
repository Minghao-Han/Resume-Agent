// Shared by server and browser: no server-only imports.
import { z } from "zod";
import { en } from "./i18n/messages/en";
import { createTranslator, type Translate } from "./i18n/translate";
import type { Messages } from "./i18n/messages/zh";

/**
 * Every error the server reports is one of these codes: the keys of the `errors` section of the message
 * files. The server never sends a sentence for the user to read; the page turns the code into text in
 * the interface language.
 */
export type ErrorCode = keyof Messages["errors"];

export type ErrorParams = Record<string, string | number>;

/**
 * An error as it travels from server to page.
 * - `params` fill the placeholders of the code's message. Technical text that has no translation (a
 *   message from the model provider, a file path, a zod issue) travels as a parameter, usually `detail`.
 * - `causes` are the errors behind this one, shown after its message.
 */
export type ErrorInfo = { code: ErrorCode; params?: ErrorParams; causes?: ErrorInfo[] };

export const errorInfoSchema: z.ZodType<ErrorInfo> = z.lazy(() =>
  z.object({
    code: z.string().refine((code): code is ErrorCode => code in en.errors),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    causes: z.array(errorInfoSchema).optional(),
  }),
) as z.ZodType<ErrorInfo>;

export function errorInfo(code: ErrorCode, params?: ErrorParams, causes?: ErrorInfo[]): ErrorInfo {
  return { code, ...(params && { params }), ...(causes && causes.length > 0 && { causes }) };
}

/** The text of an error in the language of `t`. Its causes follow its own message, joined by `common.clauseSeparator`. */
export function errorText(t: Translate, info: ErrorInfo): string {
  const own = t(`errors.${info.code}`, info.params);
  if (!info.causes || info.causes.length === 0) return own;
  return `${own}${info.causes.map((cause) => errorText(t, cause)).join(t("common.clauseSeparator"))}`;
}

const english = createTranslator("en");

/** The English text of an error: for logs, for `Error.message`, and for anything the model reads. */
export function englishErrorText(info: ErrorInfo): string {
  return errorText(english, info);
}

/** An error that carries its code. `message` is always the English text. */
export class AppError extends Error {
  readonly info: ErrorInfo;
  /** The HTTP status an API route answers with when this error reaches it. */
  readonly status: number;

  constructor(code: ErrorCode, params?: ErrorParams, options?: { causes?: ErrorInfo[]; status?: number }) {
    const info = errorInfo(code, params, options?.causes);
    super(englishErrorText(info));
    this.name = "AppError";
    this.info = info;
    this.status = options?.status ?? 500;
  }
}

/** The plain message of anything thrown: untranslated technical text, for a `detail` parameter. */
export function errorDetail(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The ErrorInfo of anything thrown: its own when it is an AppError, otherwise INTERNAL_ERROR with the message as detail. */
export function toErrorInfo(err: unknown): ErrorInfo {
  if (err instanceof AppError) return err.info;
  return errorInfo("INTERNAL_ERROR", { detail: errorDetail(err) });
}

/** Whether `value` is the `{ code, params?, causes? }` an API error body or a run result carries. */
export function isErrorInfo(value: unknown): value is ErrorInfo {
  return errorInfoSchema.safeParse(value).success;
}
