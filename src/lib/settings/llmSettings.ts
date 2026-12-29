import { z } from "zod";
import { parseLlmConfig, type LlmClient, type LlmConfig, type ModelTier } from "@/lib/framework";
import { DEFAULT_LLM_API_FORMAT, llmApiFormatSchema, type LlmApiFormat } from "@/lib/framework/llmFormat";
import { AppError, errorDetail, errorInfo, type ErrorInfo } from "@/lib/errors";
import { parseEnv, updateEnv } from "./envFile";

export interface EnvFileFs {
  read(path: string): Promise<string | null>; // null when the file is missing
  write(path: string, content: string): Promise<void>; // owner-only (0600), atomic
}

export type LlmSettingsInput = { apiFormat?: LlmApiFormat; baseUrl: string; apiKey: string; modelFast: string; modelStandard: string; modelStrong: string };

// A quote or a control character (including a newline) would corrupt or inject lines into the env file.
const safeText = z.string().trim().refine((value) => !/['\p{Cc}]/u.test(value));
const baseUrl = safeText.refine((value) => {
  if (value === "") return true;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
});
const apiKey = safeText.refine((value) => !/\s/.test(value));

export const llmSettingsInputSchema: z.ZodType<LlmSettingsInput> = z.object({
  apiFormat: llmApiFormatSchema.optional(),
  baseUrl,
  apiKey,
  modelFast: safeText,
  modelStandard: safeText,
  modelStrong: safeText,
});

export type LlmSettingsView = {
  apiFormat: LlmApiFormat | null;
  baseUrl: string; modelFast: string; modelStandard: string; modelStrong: string;
  apiKeySet: boolean; apiKeyLast4: string; missing: string[];
};

const MIN_KEY_LENGTH_FOR_HINT = 12;

export class LlmSettingsStore {
  constructor(
    private readonly envPath: string,
    private readonly fs: EnvFileFs,
    private readonly processEnv: Record<string, string | undefined>,
  ) {}

  /** The whole process environment with the file values on top; a key present in the file wins even when empty. */
  async source(): Promise<Record<string, string | undefined>> {
    const content = await this.fs.read(this.envPath);
    return { ...this.processEnv, ...(content === null ? {} : parseEnv(content)) };
  }

  async view(): Promise<LlmSettingsView> {
    const source = await this.source();
    const key = (source.LLM_API_KEY ?? "").trim();
    const parsed = parseLlmConfig(source);
    const format = llmApiFormatSchema.safeParse(source.LLM_API_FORMAT?.trim() || DEFAULT_LLM_API_FORMAT);
    return {
      apiFormat: format.success ? format.data : null,
      baseUrl: (source.LLM_BASE_URL ?? "").trim(),
      modelFast: (source.LLM_MODEL_FAST ?? "").trim(),
      modelStandard: (source.LLM_MODEL_STANDARD ?? "").trim(),
      modelStrong: (source.LLM_MODEL_STRONG ?? "").trim(),
      apiKeySet: key !== "",
      apiKeyLast4: key.length >= MIN_KEY_LENGTH_FOR_HINT ? key.slice(-4) : "",
      missing: parsed.ok ? [] : parsed.missing,
    };
  }

  async save(input: LlmSettingsInput): Promise<LlmSettingsView> {
    const updates: Record<string, string> = {
      LLM_BASE_URL: input.baseUrl,
      LLM_MODEL_FAST: input.modelFast,
      LLM_MODEL_STANDARD: input.modelStandard,
      LLM_MODEL_STRONG: input.modelStrong,
    };
    if (input.apiFormat !== undefined) updates.LLM_API_FORMAT = input.apiFormat;
    if (input.apiKey !== "") updates.LLM_API_KEY = input.apiKey;
    const content = (await this.fs.read(this.envPath)) ?? "";
    await this.fs.write(this.envPath, updateEnv(content, updates));
    return this.view();
  }
}

export const TEST_TIMEOUT_MS = 20000;
export type TierTestResult = { ok: true } | { ok: false; error: ErrorInfo };

/** `info` with every occurrence of `secret` in its text parameters (and its causes') replaced by ***. */
export function maskErrorInfo(info: ErrorInfo, secret: string): ErrorInfo {
  if (secret === "") return info;
  const params = info.params && Object.fromEntries(
    Object.entries(info.params).map(([name, value]) => [name, typeof value === "string" ? value.split(secret).join("***") : value]),
  );
  const causes = info.causes?.map((cause) => maskErrorInfo(cause, secret));
  return { code: info.code, ...(params && { params }), ...(causes && { causes }) };
}

const TIERS: ModelTier[] = ["fast", "standard", "strong"];

export async function testConnection(
  config: LlmConfig,
  deps: { makeClient: (config: LlmConfig) => LlmClient; timeoutMs?: number },
): Promise<Record<ModelTier, TierTestResult>> {
  const timeoutMs = deps.timeoutMs ?? TEST_TIMEOUT_MS;

  // An error must never carry the key; the client already scrubs it, this is defence in depth.
  // A coded error keeps its code; any other message (the provider's, the SDK's) is technical detail.
  function failure(error: unknown): TierTestResult {
    const info = error instanceof AppError ? error.info : errorInfo("LLM_TEST_FAILED", { detail: errorDetail(error) });
    return { ok: false, error: maskErrorInfo(info, config.apiKey) };
  }

  let client: LlmClient;
  try {
    client = deps.makeClient(config);
  } catch (error) {
    const result = failure(error);
    return { fast: result, standard: result, strong: result };
  }

  async function testTier(tier: ModelTier): Promise<TierTestResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AppError("LLM_TEST_TIMEOUT")), timeoutMs);
    });
    try {
      await Promise.race([
        client.complete({ tier, messages: [{ role: "user", content: "ping" }], tools: [] }),
        timeout,
      ]);
      return { ok: true };
    } catch (error) {
      return failure(error);
    } finally {
      clearTimeout(timer);
    }
  }

  const results = await Promise.all(TIERS.map(testTier));
  return { fast: results[0], standard: results[1], strong: results[2] };
}
