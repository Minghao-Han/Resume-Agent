import { AppError, errorDetail, errorInfo, type ErrorCode, type ErrorInfo, type ErrorParams } from "../errors";

/**
 * The error `code` around anything thrown. The code's message ends with `{detail}`: a coded error
 * becomes the cause (and `detail` is empty); anything else gives its technical text as `detail`.
 */
export function wrapError(code: ErrorCode, err: unknown, params?: ErrorParams): ErrorInfo {
  if (err instanceof AppError) return errorInfo(code, { ...params, detail: "" }, [err.info]);
  return errorInfo(code, { ...params, detail: errorDetail(err) });
}
