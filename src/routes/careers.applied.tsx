import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

export const Route = createFileRoute("/careers/applied")({
  validateSearch: z.object({
    job: z.string().max(200).optional().catch(undefined),
    ref: z.string().max(20).optional().catch(undefined),
  }),
  head: () => ({
    meta: [{ title: "Application received" }, { name: "robots", content: "noindex,nofollow" }],
  }),
  component: function Applied() {
    const { ref } = Route.useSearch();
    return (
      <div className="cs-wrap cs-section" style={{ maxWidth: "40rem" }}>
        <h1 tabIndex={-1} ref={(el) => el?.focus()}>
          Thank you. We got your application.
        </h1>
        <p>
          We sent a confirmation to your email. A person on the team will look at your application
          and get back to you. You do not need to do anything else.
        </p>
        {ref && (
          <p className="cs-note">
            Your reference: <strong>{ref}</strong>. Keep it if you write to us.
          </p>
        )}
        <p>
          <Link to="/careers/jobs" className="cs-btn ghost">
            See more jobs
          </Link>
        </p>
      </div>
    );
  },
});
