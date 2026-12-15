import { describe, expect, it } from "vitest";
import {
  ROLE_DEFINITIONS,
  ROLE_KEYS,
  ROLE_NAMES,
  can,
  isRoleKey,
  roleNames,
} from "../../src/lib/roles";

describe("role model", () => {
  it("has the seven Magnet roles with the exact names", () => {
    expect(ROLE_DEFINITIONS.map((r) => r.name)).toEqual([
      "Magnet Admin",
      "Recruiter",
      "Hiring Manager",
      "Interviewer",
      "Coordinator",
      "Agency",
      "Viewer",
    ]);
    expect(ROLE_KEYS).toHaveLength(7);
    expect(ROLE_NAMES.magnet_admin).toBe("Magnet Admin");
    expect(isRoleKey("recruiter")).toBe(true);
    expect(isRoleKey("root")).toBe(false);
    expect(roleNames(["viewer", "unknown"])).toEqual(["Viewer", "unknown"]);
  });

  it("only admins manage settings and users; agencies see no candidates or reports", () => {
    expect(can(["magnet_admin"], "settings.manage")).toBe(true);
    for (const r of ROLE_KEYS.filter((k) => k !== "magnet_admin")) {
      expect(can([r], "settings.manage")).toBe(false);
      expect(can([r], "users.manage")).toBe(false);
    }
    expect(can(["agency"], "candidates.view")).toBe(false);
    expect(can(["agency"], "reports.view")).toBe(false);
    expect(can(["recruiter"], "jobs.manage")).toBe(true);
    expect(can(["interviewer"], "jobs.manage")).toBe(false);
    expect(can([], "home.view")).toBe(false);
    for (const r of ROLE_KEYS) expect(can([r], "home.view")).toBe(true);
  });
});
