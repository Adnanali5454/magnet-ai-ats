/**
 * Price table in US dollars per 1 million tokens (audio: per minute). These are list prices written down by hand and can go stale:
 * check them against the provider price pages when changing models. An unknown model costs 0 and is flagged `priceKnown: false` in the log.
 */
export interface Price {
  inputPerM: number;
  outputPerM: number;
}

export const PRICES: Record<string, Price> = {
  "gpt-4o": { inputPerM: 2.5, outputPerM: 10 },
  "gpt-4o-mini": { inputPerM: 0.15, outputPerM: 0.6 },
  "gpt-4.1": { inputPerM: 2, outputPerM: 8 },
  "gpt-4.1-mini": { inputPerM: 0.4, outputPerM: 1.6 },
  "text-embedding-3-small": { inputPerM: 0.02, outputPerM: 0 },
  "text-embedding-3-large": { inputPerM: 0.13, outputPerM: 0 },
  "claude-opus-5-6": { inputPerM: 4, outputPerM: 20 },
  "claude-sonnet-5-6": { inputPerM: 2, outputPerM: 10 },
  "claude-sonnet-4-6": { inputPerM: 3, outputPerM: 15 },
  "claude-haiku-4-5": { inputPerM: 1, outputPerM: 5 },
  mock: { inputPerM: 0, outputPerM: 0 },
};
/** Audio transcription, dollars per minute. */
export const AUDIO_PER_MINUTE: Record<string, number> = {
  "whisper-1": 0.006,
  "gpt-4o-mini-transcribe": 0.003,
  "gpt-4o-transcribe": 0.006,
};

export function priceKnown(model: string): boolean {
  return model in PRICES || model in AUDIO_PER_MINUTE;
}

export function costUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  audioSeconds = 0,
): number {
  const p = PRICES[model];
  const tokens = p ? (inputTokens * p.inputPerM + outputTokens * p.outputPerM) / 1_000_000 : 0;
  const audio = ((AUDIO_PER_MINUTE[model] ?? 0) * audioSeconds) / 60;
  return tokens + audio;
}
