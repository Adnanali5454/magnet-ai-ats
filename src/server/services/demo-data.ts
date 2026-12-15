import type { RoleKey } from "@/lib/roles";

/** Invented people for local development and tests. example.test addresses only. */
export const DEMO_USERS: { email: string; name: string; roles: RoleKey[] }[] = [
  { email: "asha.admin@example.test", name: "Asha Admin", roles: ["magnet_admin"] },
  { email: "rohan.recruiter@example.test", name: "Rohan Recruiter", roles: ["recruiter"] },
  { email: "meera.manager@example.test", name: "Meera Manager", roles: ["hiring_manager"] },
  { email: "ivan.interviewer@example.test", name: "Ivan Interviewer", roles: ["interviewer"] },
  { email: "cara.coordinator@example.test", name: "Cara Coordinator", roles: ["coordinator"] },
  { email: "ajay.agency@example.test", name: "Ajay Agency", roles: ["agency"] },
  { email: "vera.viewer@example.test", name: "Vera Viewer", roles: ["viewer"] },
];
