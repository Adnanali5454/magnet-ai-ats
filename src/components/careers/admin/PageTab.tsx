import { Puck, type Data } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import "../careers.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { PageData } from "@/lib/careers-page";
import { puckConfig } from "./puck-config";

interface Version {
  id: string;
  version: number;
  status: string;
  note: string | null;
  blocks: number;
  created_at: string;
  published_at: string | null;
}
interface Pages {
  draft: Version | null;
  published: Version | null;
  working_data: PageData;
  has_unpublished_changes: boolean;
  versions: Version[];
}

/** The Puck editor for the careers home page. Save draft any time; Publish makes it live (Magnet Admin and Recruiter). */
export default function PageTab({ canPublish }: { canPublish: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["careers-page"], queryFn: () => app<Pages>("/careers/page") });
  const current = useRef<PageData | null>(null);
  const [dirty, setDirty] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      app("/careers/page/draft", {
        method: "PUT",
        body: { data: current.current ?? q.data!.working_data },
      }),
    onSuccess: () => {
      setDirty(false);
      toast("Draft saved");
      void qc.invalidateQueries({ queryKey: ["careers-page"] });
    },
    onError: toastError,
  });
  const publish = useMutation({
    mutationFn: async (versionId?: string) => {
      if (!versionId && current.current)
        await app("/careers/page/draft", { method: "PUT", body: { data: current.current } });
      return app("/careers/page/publish", { method: "POST", body: { version_id: versionId } });
    },
    onSuccess: () => {
      setDirty(false);
      toast("Published. The careers site shows it now.");
      void qc.invalidateQueries({ queryKey: ["careers-page"] });
    },
    onError: toastError,
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground">Loading the editor...</p>;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not load the page.
      </p>
    );
  const p = q.data;
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">
        Drag blocks onto the page and edit them on the right. Nothing is public until you press
        Publish.{" "}
        {p.published
          ? `Live now: version ${p.published.version}.`
          : "Not published yet: visitors see the starter page."}
        {dirty && " You have changes that are not saved."}
      </p>
      <div className="overflow-hidden rounded-xl border" style={{ height: "78vh", minHeight: 560 }}>
        <Puck
          config={puckConfig}
          data={p.working_data as unknown as Data}
          onChange={(d) => {
            current.current = d as unknown as PageData;
            setDirty(true);
          }}
          overrides={{
            headerActions: () => (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => save.mutate()}
                  disabled={save.isPending}
                >
                  Save draft
                </Button>
                {canPublish && (
                  <Button
                    size="sm"
                    onClick={() => {
                      if (window.confirm("Publish this page to the public careers site?"))
                        publish.mutate(undefined);
                    }}
                    disabled={publish.isPending}
                  >
                    Publish
                  </Button>
                )}
              </>
            ),
          }}
        />
      </div>
      <h3 className="mb-2 mt-6 text-sm font-semibold">Versions</h3>
      <ul className="divide-y rounded-xl border text-sm">
        {p.versions.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
            <span>
              Version {v.version}{" "}
              <span className="text-muted-foreground">
                ({v.status}, {v.blocks} blocks,{" "}
                {new Date(v.published_at ?? v.created_at).toLocaleString()})
                {v.note ? ` ${v.note}` : ""}
              </span>
            </span>
            {canPublish && v.status === "archived" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  if (window.confirm(`Publish version ${v.version} again?`)) publish.mutate(v.id);
                }}
              >
                Publish this version
              </Button>
            )}
          </li>
        ))}
        {p.versions.length === 0 && (
          <li className="px-4 py-2 text-muted-foreground">No versions yet.</li>
        )}
      </ul>
    </div>
  );
}
