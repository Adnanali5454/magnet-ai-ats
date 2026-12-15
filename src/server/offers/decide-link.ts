/** Deciding from a Teams link. The link names the step and the action; the person must also be signed in and allowed (same rules as the app). */
import type { Db } from "../db/client";
import { AtsError, E } from "../ats/ctx";
import { actorFromAuth } from "../ats/actor";
import type { SessionUser } from "../api/http";
import { sessionAuth } from "../rest/router";
import { describeLink, claimGroup, groupOf, releaseGroup } from "./links";
import { decideOffer, getOffer } from "./service";

export async function decideWithLink(
  db: Db,
  user: SessionUser,
  token: string,
  comment: string | undefined,
  ip: string | null,
) {
  const d = await describeLink(db, token);
  if (d.state === "not_found") throw E.notFound("This link is not valid any more");
  if (d.state === "used" || d.state === "closed")
    throw new AtsError(410, "link_used", "This link was already used or the decision is made.");
  if (d.state === "expired")
    throw new AtsError(
      410,
      "link_expired",
      "This link has expired. Open the offer in Magnet to decide.",
    );
  const link = await groupOf(db, token);
  const actor = actorFromAuth(db, sessionAuth(user), "web", ip);
  if (d.action === "reject" && !comment?.trim()) throw E.invalid("Say why you are sending it back");
  if (!(await claimGroup(db, link!.groupId, user.id, ip)))
    throw new AtsError(410, "link_used", "This link was already used.");
  try {
    await decideOffer(actor, d.offer_id!, d.action!, comment, {
      human: true,
      via: "decision_link",
    });
  } catch (e) {
    // refused (not your step, your own offer, ...): the link stays usable for the right person
    await releaseGroup(db, link!.groupId);
    throw e;
  }
  const o = await getOffer(actor, d.offer_id!).catch(() => null);
  return {
    decided: d.action === "approve" ? "approved" : "sent back",
    offer_code: d.offer?.code,
    status: o?.status,
  };
}

/** What the confirm page shows, plus whether this signed-in person could act. */
export async function describeForUser(db: Db, token: string, user: SessionUser | null) {
  const d = await describeLink(db, token);
  if (d.state === "not_found") return { state: d.state };
  const link = await groupOf(db, token);
  let can = false;
  if (user && d.state === "valid" && link) {
    const { can: canRole } = await import("@/lib/roles");
    can = canRole(user.roles, "offers.approve");
  }
  return {
    state: d.state,
    action: d.action,
    offer: d.offer,
    expires_at: d.expires_at,
    signed_in: !!user,
    can_decide: can,
  };
}
