import type { JourneyStep } from "./types";

/** step(title, what to do, where, tip, feature id) */
export const step = (
  title: string,
  what: string,
  where: string,
  tip: string,
  feature?: string,
): JourneyStep => ({ title, what, where, tip, feature });
