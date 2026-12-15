import type { FeatureDetail } from "./types";
import { DETAILS as A } from "./details-a";
import { DETAILS as B } from "./details-b";
import { DETAILS as C } from "./details-c";
import { HELP_DETAILS as D } from "./features-help";
import { CAMPUS_DETAILS as E } from "./features-campus";

/** Long-form detail text by feature id (every non-hub feature has one; tests/ui/nav_registry.test.ts checks). */
export const DETAILS: Record<string, FeatureDetail> = { ...A, ...B, ...C, ...D, ...E };
