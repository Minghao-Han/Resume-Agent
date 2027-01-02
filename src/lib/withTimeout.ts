import { AppError } from "./errors";

/** Bounds the caller's wait, including for dependencies without cancellation support. */
export async function withTimeout<T>(
  work: () => Promise<T>,
  ms = 300_000,
  timeoutError: () => Error = () => new AppError("TASK_TIMED_OUT"),
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError()), ms);
  });
  try {
    return await Promise.race([work(), expired]);
  } finally {
    clearTimeout(timer);
  }
}
