import { z } from "zod";
import { registerConnector } from "../registry";
import { getAiConfig, resolveProvider } from "../../ai/config";
import { getSetting } from "../../services/settings";
import { STT_SETTING } from "../../transcripts/stt";

/** Speech to text for uploaded interview audio. Uses the AI provider key (Settings > AI); the mock ships and needs nothing. */
registerConnector({
  id: "speech_to_text",
  name: "Speech to text",
  group: "AI",
  icon: "mic",
  availability: "live",
  endpointsVerified: true,
  description:
    "Turns uploaded phone interview audio or video into a transcript with speakers. Mock provider by default; switch to OpenAI once the AI key is set.",
  auth: "internal",
  noCredentialsNeeded: true,
  configSchema: z.object({}),
  credentials: [],
  async test(ctx) {
    const chosen = (
      (await getSetting(ctx.db, ctx.workspaceId, STT_SETTING)) ??
      process.env.STT_PROVIDER ??
      "mock"
    ).trim();
    if (chosen !== "openai")
      return {
        ok: true,
        message:
          "Mock speech to text is active: uploads get a labelled placeholder (scripts are read as text). Set STT_PROVIDER or the setting transcripts.stt_provider to openai for real recognition.",
      };
    const status = resolveProvider(await getAiConfig(ctx.db, ctx.workspaceId));
    return status.mock
      ? {
          ok: false,
          message:
            "OpenAI is chosen for speech to text but no AI key is set (Settings > AI). Uploads fall back to the mock.",
        }
      : {
          ok: true,
          message:
            "OpenAI speech to text is active (whisper through the AI gateway). Anthropic has no audio model.",
        };
  },
});
