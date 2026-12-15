import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app, qs } from "@/lib/app-api";

interface J {
  id: string;
  code: string;
  title: string;
  status: string;
  description_status: string;
  careers_visible: boolean;
  valid_through: string | null;
}

/** Which jobs the public can see: open + approved text + "show on careers site". */
export default function JobsTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["careers-jobs"],
    queryFn: () => app<J[]>(`/jobs${qs({ status: "open", limit: 100 })}`),
  });
  const m = useMutation({
    mutationFn: (v: { id: string; careers_visible: boolean }) =>
      app(`/jobs/${v.id}/careers`, {
        method: "PATCH",
        body: { careers_visible: v.careers_visible },
      }),
    onSuccess: () => {
      toast("Saved");
      void qc.invalidateQueries({ queryKey: ["careers-jobs"] });
    },
    onError: toastError,
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const rows = q.data ?? [];
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">
        Open jobs with an approved description are on the careers site. Hide one here if the search
        is confidential. Closing a job removes it from the site, the feeds and the sitemap.
      </p>
      <ul className="divide-y rounded-xl border text-sm">
        {rows.map((j) => (
          <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span>
              <Link
                to="/jobs/$jobId"
                params={{ jobId: j.id }}
                className="font-semibold hover:underline"
              >
                {j.title}
              </Link>{" "}
              <span className="text-muted-foreground">{j.code}</span>{" "}
              {j.description_status !== "approved" ? (
                <Badge variant="warning">Needs approval</Badge>
              ) : j.careers_visible ? (
                <Badge variant="success">On the site</Badge>
              ) : (
                <Badge variant="muted">Hidden</Badge>
              )}
            </span>
            {canEdit && (
              <Button
                size="sm"
                variant="outline"
                disabled={m.isPending}
                onClick={() => m.mutate({ id: j.id, careers_visible: !j.careers_visible })}
              >
                {j.careers_visible ? "Hide from site" : "Show on site"}
              </Button>
            )}
          </li>
        ))}
        {rows.length === 0 && <li className="px-4 py-3 text-muted-foreground">No open jobs.</li>}
      </ul>
    </div>
  );
}
