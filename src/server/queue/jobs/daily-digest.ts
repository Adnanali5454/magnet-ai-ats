import { z } from "zod";
import { defineJob } from "../registry";

export interface DigestSection {
  title: string;
  lines: string[];
}
/** Phase 6 fills this from real data and sends it to Teams and email. Until then the digest is empty and nothing is sent. */
export const digestBuilder: { build: () => Promise<DigestSection[]> } = { build: async () => [] };

export const dailyDigest = defineJob({
  name: "digest.daily",
  label: "Daily digest",
  description:
    "Builds the morning summary of what needs attention. Sends nothing until the messaging channels exist.",
  payload: z.object({}),
  schedule: { cron: "0 9 * * 1-5" },
  retryLimit: 1,
  async handler(_p, ctx) {
    const sections = await digestBuilder.build();
    ctx.log("digest built", { sections: sections.length });
  },
});
