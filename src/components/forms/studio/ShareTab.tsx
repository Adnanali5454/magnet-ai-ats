/* eslint-disable @typescript-eslint/no-explicit-any */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Field } from "@/components/ats/ui";
import { toast } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, qs } from "@/lib/app-api";

const copy = async (t: string) => {
  try {
    await navigator.clipboard.writeText(t);
    toast("Copied");
  } catch {
    toast("Select the text and copy it");
  }
};

export function ShareTab({ formId }: { formId: string }) {
  const [source, setSource] = useState("");
  const [campaign, setCampaign] = useState("");
  const q = useQuery({
    queryKey: ["forms", formId, "share", source, campaign],
    queryFn: () => app<any>(`/forms/${formId}/share${qs({ source, campaign })}`),
  });
  if (q.isPending) return <p>Loading</p>;
  if (q.isError) return <p role="alert">{(q.error as Error).message}</p>;
  const d = q.data;
  const NAMES: Record<string, string> = {
    standard: "Standard embed",
    fullpage: "Full page link",
    popup: "Popup button",
    slider: "Slider (opens from the side)",
    sidetab: "Side tab",
    popover: "Popover bubble",
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        {!d.live && (
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            The form is not live. Links show "not available" until you publish.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Source (for example linkedin)">
            <Input value={source} onChange={(e) => setSource(e.target.value.toLowerCase())} />
          </Field>
          <Field label="Campaign">
            <Input value={campaign} onChange={(e) => setCampaign(e.target.value)} />
          </Field>
        </div>
        <Field label="Link">
          <div className="flex gap-2">
            <Input readOnly value={d.link} />
            <Button onClick={() => copy(d.link)}>Copy</Button>
          </div>
        </Field>
        <Field label="Pre-filled link example">
          <div className="flex gap-2">
            <Input readOnly value={d.prefilled_example} />
            <Button onClick={() => copy(d.prefilled_example)}>Copy</Button>
          </div>
        </Field>
        <p className="text-sm text-muted-foreground">{d.hidden_fields}</p>
        <div className="flex items-start gap-4">
          <div
            className="h-40 w-40 rounded-lg bg-white p-2"
            role="img"
            aria-label="QR code for the form link"
            dangerouslySetInnerHTML={{ __html: d.qr_svg }}
          />
          <div className="space-y-2 text-sm">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const b = new Blob([d.qr_svg], { type: "image/svg+xml" });
                const a = document.createElement("a");
                a.href = URL.createObjectURL(b);
                a.download = "form-qr.svg";
                a.click();
              }}
            >
              Download QR (SVG)
            </Button>
            <div>
              <a className="underline" href={d.share.whatsappUrl} target="_blank" rel="noreferrer">
                Share on WhatsApp
              </a>
            </div>
            <div>
              <a className="underline" href={d.share.smsUrl}>
                Share by SMS
              </a>
            </div>
            <div>
              <a
                className="underline"
                href={`mailto:?subject=${encodeURIComponent(d.share.email.subject)}&body=${encodeURIComponent(d.share.email.body)}`}
              >
                Share by email
              </a>
            </div>
          </div>
        </div>
      </section>
      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-semibold">Embed</h2>
        {Object.entries(d.embeds).map(([k, code]) => (
          <div key={k}>
            <div className="mb-1 flex items-center justify-between">
              <strong className="text-sm">{NAMES[k] ?? k}</strong>
              <Button variant="ghost" size="sm" onClick={() => copy(code as string)}>
                Copy
              </Button>
            </div>
            <pre className="overflow-auto rounded-lg bg-muted p-2 text-xs">{code as string}</pre>
          </div>
        ))}
      </section>
    </div>
  );
}
