import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet } from "lucide-react";
import { useRef, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { Pool } from "@/lib/ats-types";
import type { ImportPreview } from "@/lib/intake-types";

interface FieldDef {
  key: string;
  label: string;
  required: boolean;
}
async function toBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000)
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function ImportPanel({ onStarted }: { onStarted: (batchId: string) => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [jobId, setJobId] = useState("");
  const [poolId, setPoolId] = useState("");
  const [saveAs, setSaveAs] = useState("");
  const fields = useQuery({
    queryKey: ["intake", "fields"],
    queryFn: () => app<{ fields: FieldDef[] }>("/intake/import-fields"),
  });
  const saved = useQuery({
    queryKey: ["intake", "mappings"],
    queryFn: () =>
      app<{ mappings: { id: string; name: string; mapping: Record<string, string> }[] }>(
        "/intake/mappings",
      ),
  });
  const jobs = useQuery({
    queryKey: ["jobs", "open-list"],
    queryFn: () => app<{ id: string; title: string }[]>("/jobs?status=open"),
  });
  const pools = useQuery({ queryKey: ["pools"], queryFn: () => app<Pool[]>("/pools") });

  const doPreview = useMutation({
    mutationFn: async (v: { f: { name: string; b64: string }; m?: Record<string, string> }) =>
      app<ImportPreview>("/intake/imports/preview", {
        method: "POST",
        body: {
          filename: v.f.name,
          content_base64: v.f.b64,
          mapping: v.m && Object.keys(v.m).length ? v.m : undefined,
        },
      }),
    onSuccess: (p) => (setPreview(p), setMapping(p.mapping)),
    onError: toastError,
  });
  const run = useMutation({
    mutationFn: () =>
      app<{ batch_id: string; queued: number; row_errors: number }>("/intake/imports", {
        method: "POST",
        body: {
          filename: file!.name,
          content_base64: file!.b64,
          mapping,
          job_id: jobId || null,
          pool_id: poolId || null,
          save_mapping_as: saveAs || undefined,
          dry_run: false,
        },
      }),
    onSuccess: (r) => {
      toast(
        `Import started: ${r.queued} rows queued${r.row_errors ? `, ${r.row_errors} with errors` : ""}`,
      );
      qc.invalidateQueries({ queryKey: ["intake"] });
      onStarted(r.batch_id);
    },
    onError: toastError,
  });

  const pick = async (f: File) => {
    if (f.size > 10 * 1024 * 1024)
      return toastError(new Error("The file is larger than 10 MB. Split it into smaller files."));
    const x = { name: f.name, b64: await toBase64(f) };
    setFile(x);
    setPreview(null);
    doPreview.mutate({ f: x });
  };

  return (
    <div className="space-y-5">
      <section className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold">Import a spreadsheet</h2>
            <p className="text-sm text-muted-foreground">
              CSV or XLSX, one person per row. Up to 5,000 rows and 10 MB. Running the same sheet
              again adds nobody twice.
            </p>
          </div>
          <Button variant="outline" onClick={() => input.current?.click()}>
            <FileSpreadsheet /> {file ? "Choose another file" : "Choose a file"}
          </Button>
          <input
            ref={input}
            type="file"
            accept=".csv,.xlsx,.tsv,.txt"
            hidden
            onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])}
            aria-label="Choose a spreadsheet"
          />
        </div>
        {file && <p className="text-sm font-medium">{file.name}</p>}
        {doPreview.isPending && (
          <p className="text-sm text-muted-foreground">Reading the sheet...</p>
        )}
      </section>

      {preview && (
        <>
          <section className="surface-card space-y-4 p-5" aria-label="Column mapping">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h3 className="font-display text-base font-bold">1. Match your columns</h3>
              <Field label="Use a saved mapping" className="w-56">
                <Select
                  value=""
                  onChange={(e) => {
                    const m = saved.data?.mappings.find((x) => x.id === e.target.value);
                    if (m && file) {
                      setMapping(m.mapping);
                      doPreview.mutate({ f: file, m: m.mapping });
                    }
                  }}
                >
                  <option value="">Pick one...</option>
                  {(saved.data?.mappings ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(fields.data?.fields ?? []).map((f) => (
                <Field key={f.key} label={`${f.label}${f.required ? " *" : ""}`}>
                  <Select
                    value={mapping[f.key] ?? ""}
                    onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value }))}
                  >
                    <option value="">Not in my sheet</option>
                    {preview.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  file &&
                  doPreview.mutate({
                    f: file,
                    m: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)),
                  })
                }
                disabled={doPreview.isPending}
              >
                Check again
              </Button>
              {preview.missing_required.length > 0 && (
                <span className="text-sm text-pole-text">
                  Match: {preview.missing_required.join(", ")}
                </span>
              )}
            </div>
          </section>

          <section className="surface-card space-y-4 p-5" aria-label="Preview">
            <h3 className="font-display text-base font-bold">2. Check the dry run</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Rows", preview.total_rows, ""],
                ["Would be added", preview.would_create, "text-success-text"],
                ["Already in Magnet", preview.would_attach, "text-muted-foreground"],
                [
                  "Rows with problems",
                  preview.row_errors.length,
                  preview.row_errors.length ? "text-pole-text" : "",
                ],
              ].map(([l, n, tone]) => (
                <div key={l as string} className="rounded-xl border border-border p-3">
                  <span className={`block font-display text-2xl font-extrabold ${tone}`}>
                    {n as number}
                  </span>
                  <span className="text-xs font-semibold text-muted-foreground">{l as string}</span>
                </div>
              ))}
            </div>
            {preview.repeated_in_file > 0 && (
              <p className="text-sm text-muted-foreground">
                {preview.repeated_in_file} rows repeat someone else in this sheet and will be
                skipped.
              </p>
            )}
            <div className="overflow-auto rounded-xl border border-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/60 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Row</th>
                    <th className="px-3 py-2">Name</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Phone</th>
                    <th className="px-3 py-2">Company</th>
                    <th className="px-3 py-2">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((s) => (
                    <tr key={s.row} className="border-t border-border">
                      <td className="px-3 py-2">{s.row}</td>
                      <td className="px-3 py-2">{s.data.fullName}</td>
                      <td className="px-3 py-2">{s.data.email}</td>
                      <td className="px-3 py-2">{s.data.phone}</td>
                      <td className="px-3 py-2">{s.data.currentCompany}</td>
                      <td className="px-3 py-2">
                        {s.errors.length ? (
                          <Badge variant="pole">{s.errors.join("; ")}</Badge>
                        ) : (
                          <Badge variant="success">OK</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.row_errors.length > 0 && (
              <details className="rounded-xl bg-pole/5 p-3 text-sm">
                <summary className="cursor-pointer font-semibold text-pole-text">
                  {preview.row_errors.length} rows will be skipped. See why.
                </summary>
                <ul className="mt-2 max-h-48 space-y-0.5 overflow-auto text-xs">
                  {preview.row_errors.map((r) => (
                    <li key={r.row}>
                      Row {r.row + 1}: {r.errors.join("; ")}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <section className="surface-card space-y-4 p-5" aria-label="Import">
            <h3 className="font-display text-base font-bold">3. Import</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Add to a job">
                <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
                  <option value="">No job</option>
                  {(jobs.data ?? []).map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.title}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Add to a talent pool">
                <Select value={poolId} onChange={(e) => setPoolId(e.target.value)}>
                  <option value="">No pool</option>
                  {(pools.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Save this mapping as" hint="Optional">
                <input
                  className={fieldCls}
                  value={saveAs}
                  onChange={(e) => setSaveAs(e.target.value)}
                  placeholder="Campus sheet"
                />
              </Field>
            </div>
            <Button
              onClick={() => run.mutate()}
              disabled={
                run.isPending ||
                preview.missing_required.length > 0 ||
                preview.would_create + preview.would_attach === 0
              }
            >
              {run.isPending
                ? "Starting..."
                : `Import ${preview.would_create + preview.would_attach} people`}
            </Button>
          </section>
        </>
      )}
    </div>
  );
}
