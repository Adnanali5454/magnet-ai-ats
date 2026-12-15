import { useEffect, useState } from "react";
import { readProgress, type JourneyProgress } from "@/lib/journey-progress";

/** The person's journey progress, kept in step with other tabs and with the pill. Null on the server and before mount. */
export function useJourneyProgress(userId: string | undefined): JourneyProgress | null {
  const [p, setP] = useState<JourneyProgress | null>(null);
  useEffect(() => {
    if (!userId) return;
    const sync = () => setP(readProgress(userId));
    sync();
    window.addEventListener("magnet:journey-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("magnet:journey-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, [userId]);
  return p;
}
