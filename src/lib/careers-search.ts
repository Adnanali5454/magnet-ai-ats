import { z } from "zod";

const str = (max = 100) => z.string().max(max).optional().catch(undefined);
/** The filters of the public job list, kept in the address so a filtered list can be shared. */
export const jobSearch = z.object({
  q: str(),
  location: str(),
  type: str(40),
  team: str(),
  mode: str(40),
  exp: z.coerce.number().min(0).max(60).optional().catch(undefined),
});
