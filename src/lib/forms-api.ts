/* eslint-disable @typescript-eslint/no-explicit-any */
/** Server function for the public form page: finds the form, picks the A/B variant (sticky through a cookie), counts the view, loads a saved partial. */
import { createServerFn } from "@tanstack/react-start";

export const loadFormPage = createServerFn({ method: "GET" })
  .validator((d: { slug: string; v?: string; r?: string }) => d)
  .handler(async ({ data }) => {
    const { getRequestHeader, setResponseHeader, setResponseStatus } =
      await import("@tanstack/react-start/server");
    const { getDb } = await import("@/server/db/client");
    const pub = await import("@/server/forms/public");
    const { AtsError } = await import("@/server/ats/ctx");
    const db = getDb();
    const ua = getRequestHeader("user-agent") ?? "";
    const cookie = getRequestHeader("cookie") ?? "";
    const common = await import("@/server/forms/common");
    const { clientIp } = await import("@/server/api/http");
    const xff = getRequestHeader("x-forwarded-for");
    const ip = xff
      ? clientIp(new Request("http://local/", { headers: { "x-forwarded-for": xff } }))
      : null;
    // the side of an A/B test is assigned by the server and kept in a signed cookie; the link cannot choose it
    const sticky = common.readVariantCookie(data.slug, cookie);
    try {
      const form = await pub.loadPublicForm(db, data.slug, sticky);
      if (form.state !== "open") setResponseStatus(410);
      else {
        // the side of an A/B test and the moment the page was opened, both signed
        setResponseHeader("set-cookie", [
          ...(sticky !== form.variant ? [common.variantSetCookie(data.slug, form.variant)] : []),
          common.stampSetCookie(data.slug),
        ]);
        const f = await pub.findForm(db, data.slug);
        await pub.recordView(db, f, form.variant, ua, ip);
      }
      let resume = null as null | {
        token: string;
        answers: Record<string, any>;
        current: string | null;
        locale: string | null;
      };
      if (data.r && form.state === "open") {
        try {
          const r = await pub.resumeResponse(db, data.slug, data.r, { ip, ua, cookie });
          if (!r.done)
            resume = {
              token: data.r,
              answers: r.answers,
              current: r.current ?? null,
              locale: r.locale ?? null,
            };
        } catch {
          resume = null;
        }
      }
      return { found: true as const, form, resume };
    } catch (e) {
      if (e instanceof AtsError) {
        setResponseStatus(404);
        return { found: false as const };
      }
      throw e;
    }
  });
