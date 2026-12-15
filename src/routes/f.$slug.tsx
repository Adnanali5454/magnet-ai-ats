import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { FormRunner } from "@/components/forms/runner/FormRunner";
import { liveClient } from "@/components/forms/runner/client";
import { loadFormPage } from "@/lib/forms-api";
import type { Answers } from "@/lib/forms/types";

/** Public candidate form. No login, no staff shell. /f/<slug>?source=linkedin&campaign=october&job=JOB-0001&lang=hi&a.city=Pune&r=<resume link secret> */
export const Route = createFileRoute("/f/$slug")({
  validateSearch: (s: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(s).map(([k, v]) => [k, String(v)])) as Record<string, string>,
  loaderDeps: ({ search }) => ({ v: search.v, r: search.r }),
  loader: ({ params, deps }) => loadFormPage({ data: { slug: params.slug, v: deps.v, r: deps.r } }),
  head: ({ loaderData }) => {
    const f = loaderData && loaderData.found ? loaderData.form : null;
    return {
      meta: [
        { title: f ? f.name : "Form" },
        { name: "robots", content: "noindex" },
        ...(f?.definition
          ? [{ name: "theme-color", content: f.definition.theme.primary ?? "#001f31" }]
          : []),
      ],
    };
  },
  component: FormPage,
  errorComponent: () => (
    <div style={{ padding: "3rem 1rem", textAlign: "center", fontFamily: "system-ui" }}>
      <h1>Something went wrong</h1>
      <p>Please try again in a moment.</p>
    </div>
  ),
});

function FormPage() {
  const data = Route.useLoaderData();
  const [local, setLocal] = useState<NonNullable<typeof data.resume> | null>(null);
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const client = useMemo(() => liveClient(slug), [slug]);
  const hidden = useMemo(() => {
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(search))
      if (!k.startsWith("a.") && !["v", "r", "lang", "embed"].includes(k)) h[k] = v;
    return h;
  }, [search]);
  const prefill = useMemo(() => {
    const a: Answers = {};
    for (const [k, v] of Object.entries(search)) if (k.startsWith("a.")) a[k.slice(2)] = v;
    return a;
  }, [search]);
  useEffect(() => {
    // a person who comes back on the same device without the link picks up where they stopped
    if (!data.found || data.resume || search.r) return;
    let token: string | null = null;
    try {
      token = localStorage.getItem(`mf:${slug}`);
    } catch {
      return;
    }
    if (!token) return;
    fetch(`/api/forms/public/${slug}/resume?token=${encodeURIComponent(token)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (r) =>
          r &&
          !r.done &&
          setLocal({ token: token!, answers: r.answers, current: r.current, locale: r.locale }),
      )
      .catch(() => undefined);
  }, [data, slug, search.r]);
  if (!data.found)
    return (
      <div style={{ padding: "3rem 1rem", textAlign: "center", fontFamily: "system-ui" }}>
        <h1>This form is not available</h1>
        <p>The link may be old. Ask the team for a new one.</p>
      </div>
    );
  const f = data.form;
  if (f.state !== "open" || !f.definition)
    return (
      <div style={{ padding: "3rem 1rem", textAlign: "center", fontFamily: "system-ui" }}>
        <h1>{f.state === "not_open" ? "This form is not open yet" : "This form is closed"}</h1>
        <p>{f.state === "closed" ? f.closedMessage : "Please come back later."}</p>
      </div>
    );
  return (
    <FormRunner
      def={f.definition}
      client={client}
      slug={slug}
      variant={f.variant}
      hidden={hidden}
      prefill={prefill}
      key={local ? "resumed" : "fresh"}
      resume={(data.resume ?? local) as never}
      lang={search.lang}
      minutes={f.minutes}
      linkedinImport={f.linkedinImport}
      captcha={f.captcha}
      embed={search.embed === "1"}
    />
  );
}
