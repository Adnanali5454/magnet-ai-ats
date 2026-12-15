import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { HomeData } from "@/lib/home-journeys";

/** The counts behind the amber numbers. Same query key as the Home page, so both share one request. */
export function useHomeCounts(): HomeData | undefined {
  const q = useQuery({
    queryKey: ["home"],
    queryFn: () => api<HomeData>("/home"),
    staleTime: 30_000,
  });
  return q.data;
}
