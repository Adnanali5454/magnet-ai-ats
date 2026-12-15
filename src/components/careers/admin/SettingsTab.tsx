import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Field, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";

interface Settings {
  company_name: string;
  company_url: string;
  logo_url: string;
  tagline: string;
  grievance_email: string;
  apply_email_domain: string;
  accent: string;
  public_url: string;
  feeds: string[];
  careers_host_prefix: string;
}

export default function SettingsTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["careers-settings"],
    queryFn: () => app<Settings>("/careers/settings"),
  });
  const [v, setV] = useState<Settings | null>(null);
  useEffect(() => {
    if (q.data) setV(q.data);
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => {
      const {
        company_name,
        company_url,
        logo_url,
        tagline,
        grievance_email,
        apply_email_domain,
        accent,
      } = v!;
      return app("/careers/settings", {
        method: "PUT",
        body: {
          company_name,
          company_url,
          logo_url,
          tagline,
          grievance_email,
          apply_email_domain,
          accent,
        },
      });
    },
    onSuccess: () => {
      toast("Saved");
      void qc.invalidateQueries({ queryKey: ["careers-settings"] });
    },
    onError: toastError,
  });
  if (!v) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const set = (k: keyof Settings) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  return (
    <div className="grid max-w-3xl gap-6">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => (e.preventDefault(), save.mutate())}
      >
        <Field label="Company name">
          <input
            className={fieldCls}
            value={v.company_name}
            onChange={set("company_name")}
            disabled={!canEdit}
          />
        </Field>
        <Field label="Company website">
          <input
            className={fieldCls}
            value={v.company_url}
            onChange={set("company_url")}
            disabled={!canEdit}
          />
        </Field>
        <Field label="Logo address (https, optional)">
          <input
            className={fieldCls}
            value={v.logo_url}
            onChange={set("logo_url")}
            disabled={!canEdit}
          />
        </Field>
        <Field
          label="Accent colour"
          hint="Buttons use it. Text on it turns black or white by itself."
        >
          <input
            className={fieldCls}
            type="color"
            value={v.accent}
            onChange={set("accent")}
            disabled={!canEdit}
          />
        </Field>
        <Field label="Tagline">
          <input
            className={fieldCls}
            value={v.tagline}
            onChange={set("tagline")}
            disabled={!canEdit}
          />
        </Field>
        <Field label="Contact for data questions" hint="Shown on every careers page.">
          <input
            className={fieldCls}
            type="email"
            value={v.grievance_email}
            onChange={set("grievance_email")}
            disabled={!canEdit}
          />
        </Field>
        <Field
          label="Domain for apply e-mail addresses"
          hint="Addresses look like jobs+job-0007-linkedin@this-domain."
        >
          <input
            className={fieldCls}
            value={v.apply_email_domain}
            onChange={set("apply_email_domain")}
            disabled={!canEdit}
          />
        </Field>
        {canEdit && (
          <div className="sm:col-span-2">
            <Button type="submit" disabled={save.isPending}>
              Save settings
            </Button>
          </div>
        )}
      </form>
      <section aria-label="Addresses" className="rounded-xl border p-4 text-sm">
        <h3 className="mb-2 font-semibold">Public addresses</h3>
        <p>
          Careers site:{" "}
          <a
            className="text-primary-text underline"
            href={v.public_url}
            target="_blank"
            rel="noreferrer"
          >
            {v.public_url}
          </a>
        </p>
        <p className="mt-2 text-muted-foreground">Feeds for job boards:</p>
        <ul className="list-disc pl-5">
          {v.feeds.map((f) => (
            <li key={f}>
              <a className="underline" href={f} target="_blank" rel="noreferrer">
                {f}
              </a>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-muted-foreground">
          To use a careers address such as careers.example.com, ask the tech team to point it at
          this app (see the deployment guide). Any host starting with &quot;{v.careers_host_prefix}
          &quot; shows the careers home at its root.
        </p>
      </section>
    </div>
  );
}
