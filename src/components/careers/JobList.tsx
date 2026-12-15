import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useRef } from "react";
import { labelOf } from "@/lib/ats";
import type { PublicJob } from "@/server/careers/jobs";

export interface JobsView {
  jobs: PublicJob[];
  total: number;
  facets: { locations: string[]; teams: string[]; types: string[]; workModes: string[] };
  filters: {
    q?: string;
    location?: string;
    type?: string;
    team?: string;
    mode?: string;
    exp?: number;
  };
}

const typeLabel = (t: string) =>
  t === "full_time" ? "Full time" : t === "intern" ? "Internship" : "Contract";
const modeLabel = (m: string) =>
  m === "remote" ? "Remote" : m === "hybrid" ? "Hybrid" : "On site";
export function expLabel(j: Pick<PublicJob, "expMinYears" | "expMaxYears">) {
  const a = j.expMinYears,
    b = j.expMaxYears;
  if (a == null && b == null) return null;
  if (a != null && b != null) return a === b ? `${a} years` : `${a} to ${b} years`;
  return a != null ? `${a}+ years` : `Up to ${b} years`;
}
export const money = (n: number, cur: string) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: cur,
    maximumFractionDigits: 0,
  }).format(n);
export function salaryLabel(s: NonNullable<PublicJob["salary"]>) {
  const { min, max, currency } = s;
  const part =
    min != null && max != null
      ? `${money(min, currency)} to ${money(max, currency)}`
      : money((min ?? max) as number, currency);
  return `${part} a year`;
}

/** Search box and filters (plain GET form that also works without JavaScript) plus the list of open jobs. */
export function JobList({
  view,
  base,
  heading,
  limit,
  showFilters = true,
  id = "jobs",
}: {
  view: JobsView;
  base: "/careers" | "/careers/jobs";
  heading?: string;
  limit?: number;
  showFilters?: boolean;
  id?: string;
}) {
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const uid = useId();
  const f = view.filters;
  const submit = () => {
    const fd = new FormData(formRef.current!);
    const g = (k: string) => String(fd.get(k) ?? "").trim() || undefined;
    const exp = g("exp");
    void navigate({
      to: base,
      search: {
        q: g("q"),
        location: g("location"),
        type: g("type"),
        team: g("team"),
        mode: g("mode"),
        exp: exp != null && Number.isFinite(Number(exp)) ? Number(exp) : undefined,
      },
      replace: true,
      resetScroll: false,
    });
  };
  const shown = limit ? view.jobs.slice(0, limit) : view.jobs;
  const filtered = Object.values(f).some((v) => v !== undefined && v !== "");
  return (
    <section id={id} aria-labelledby={`${uid}-h`} className="cs-section">
      <div className="cs-wrap">
        <h2 id={`${uid}-h`}>{heading || "Open roles"}</h2>
        {showFilters && (
          <form
            ref={formRef}
            method="get"
            action={base}
            role="search"
            aria-label="Search jobs"
            className="cs-filters"
            onSubmit={(e) => (e.preventDefault(), submit())}
          >
            <div className="cs-field">
              <label htmlFor={`${uid}-q`}>Search</label>
              <input
                id={`${uid}-q`}
                className="cs-input"
                type="search"
                name="q"
                defaultValue={f.q ?? ""}
                placeholder="Role, skill or place"
                maxLength={100}
                onChange={() => (
                  clearTimeout(timer.current),
                  (timer.current = setTimeout(submit, 350))
                )}
              />
            </div>
            <Select
              uid={uid}
              name="location"
              label="Location"
              value={f.location}
              options={view.facets.locations}
              onChange={submit}
            />
            <Select
              uid={uid}
              name="team"
              label="Team"
              value={f.team}
              options={view.facets.teams}
              onChange={submit}
            />
            <Select
              uid={uid}
              name="type"
              label="Job type"
              value={f.type}
              options={view.facets.types}
              show={typeLabel}
              onChange={submit}
            />
            <div className="cs-field">
              <label htmlFor={`${uid}-exp`}>Your experience</label>
              <select
                id={`${uid}-exp`}
                className="cs-select"
                name="exp"
                defaultValue={f.exp != null ? String(f.exp) : ""}
                onChange={submit}
              >
                <option value="">Any</option>
                {[0, 1, 2, 3, 5, 8, 12].map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? "Fresher" : `${n} ${n === 1 ? "year" : "years"}`}
                  </option>
                ))}
              </select>
            </div>
            <noscript>
              <button className="cs-btn" type="submit">
                Search
              </button>
            </noscript>
          </form>
        )}
        <p aria-live="polite" className="cs-hint" style={{ marginBottom: "0.75rem" }}>
          {shown.length === 0
            ? "No jobs match."
            : `${shown.length} ${shown.length === 1 ? "job" : "jobs"}${filtered ? ` of ${view.total}` : ""}`}
        </p>
        {shown.length === 0 ? (
          <div className="cs-empty">
            {view.total === 0
              ? "We have no open roles right now. Please check back soon."
              : "No roles match these filters. Try fewer filters or a different word."}
            {filtered && (
              <p style={{ marginTop: "0.75rem" }}>
                <Link to={base} className="cs-link">
                  Clear all filters
                </Link>
              </p>
            )}
          </div>
        ) : (
          <ul className="cs-jobs">
            {shown.map((j) => (
              <li key={j.id}>
                <Link to="/careers/jobs/$slug" params={{ slug: j.slug }} className="cs-job">
                  <h3>{j.title}</h3>
                  <ul className="cs-meta">
                    {j.team && <li>{j.team}</li>}
                    <li>
                      {j.locations.length
                        ? j.locations.slice(0, 2).join(", ")
                        : modeLabel(j.locationType)}
                      {j.locations.length > 0 && j.locationType !== "onsite"
                        ? ` (${modeLabel(j.locationType)})`
                        : ""}
                    </li>
                    <li>{typeLabel(j.employmentType)}</li>
                    {expLabel(j) && <li>{expLabel(j)}</li>}
                    {j.salary && <li>{salaryLabel(j.salary)}</li>}
                  </ul>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Select({
  uid,
  name,
  label,
  value,
  options,
  show,
  onChange,
}: {
  uid: string;
  name: string;
  label: string;
  value?: string;
  options: string[];
  show?: (v: string) => string;
  onChange: () => void;
}) {
  return (
    <div className="cs-field">
      <label htmlFor={`${uid}-${name}`}>{label}</label>
      <select
        id={`${uid}-${name}`}
        className="cs-select"
        name={name}
        defaultValue={value ?? ""}
        onChange={onChange}
      >
        <option value="">All</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {show ? show(o) : labelOf(o)}
          </option>
        ))}
      </select>
    </div>
  );
}
