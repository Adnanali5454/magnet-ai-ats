import { useRouterState } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

/** Applications selected on the pipeline board or table: "move these 3" in Ask Magnet means these. */
let selection: string[] = [];
const subs = new Set<() => void>();
export function setAskSelection(ids: string[]) {
  if (ids.length === selection.length && ids.every((x, i) => x === selection[i])) return;
  selection = ids;
  subs.forEach((s) => s());
}
export const useAskSelection = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => selection,
    () => [],
  );

export interface AskPageContext {
  kind: "job" | "candidate" | "report" | "page";
  id?: string;
  path: string;
  label: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What the person is looking at, from the address. Only ids leave the browser. */
export function contextOfPath(pathname: string): AskPageContext {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "jobs" && UUID.test(parts[1] ?? ""))
    return { kind: "job", id: parts[1], path: pathname, label: "this job" };
  if (parts[0] === "candidates" && UUID.test(parts[1] ?? ""))
    return { kind: "candidate", id: parts[1], path: pathname, label: "this candidate" };
  if (parts[0] === "analytics") return { kind: "report", path: pathname, label: "this report" };
  return { kind: "page", path: pathname, label: "" };
}
export function useAskContext(): AskPageContext {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return contextOfPath(pathname);
}
