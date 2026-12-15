import { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";

/** pdf.js viewer wired to /api/files/<id> (candidate_files). Loaded on demand; shows the first pages as canvases. Non-PDF files get a plain note. */
export function ResumeViewer({
  fileId,
  mime,
  name,
}: {
  fileId: string;
  mime: string | null;
  name: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "none" | "error">("loading");
  const isPdf = mime === "application/pdf" || /\.pdf$/i.test(name);

  useEffect(() => {
    if (!isPdf) {
      setState("none");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/files/${fileId}`, { credentials: "same-origin" });
        if (!res.ok) return !cancelled && setState("none");
        const data = new Uint8Array(await res.arrayBuffer());
        const pdfjs = await import("pdfjs-dist");
        const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = worker;
        const pdf = await pdfjs.getDocument({ data }).promise;
        if (cancelled || !host.current) return;
        host.current.replaceChildren();
        for (let i = 1; i <= Math.min(pdf.numPages, 6); i++) {
          const page = await pdf.getPage(i);
          const vp = page.getViewport({ scale: 1.2 });
          const canvas = document.createElement("canvas");
          canvas.width = vp.width;
          canvas.height = vp.height;
          canvas.className = "mb-2 h-auto w-full rounded-lg border border-border bg-white";
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", `${name}, page ${i}`);
          host.current.appendChild(canvas);
          await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp, canvas })
            .promise;
        }
        if (!cancelled) setState("ready");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileId, isPdf, name]);

  return (
    <div>
      {state === "loading" && (
        <p className="text-sm text-muted-foreground" aria-busy="true">
          Opening the resume...
        </p>
      )}
      {state === "none" && (
        <p className="flex items-start gap-2 rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
          <FileText className="mt-0.5 size-4 shrink-0" /> No preview for this file yet. The viewer
          opens PDFs once the original is stored.
        </p>
      )}
      {state === "error" && (
        <p className="text-sm text-pole-text" role="alert">
          We could not open this resume.
        </p>
      )}
      <div ref={host} className="max-h-[32rem] overflow-y-auto" />
    </div>
  );
}
