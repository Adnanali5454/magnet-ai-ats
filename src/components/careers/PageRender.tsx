import type { ReactNode } from "react";
import {
  BLOCK_SPECS,
  safeImg,
  safeLink,
  safeYoutube,
  type PageBlock,
  type PageData,
  type Props,
} from "@/lib/careers-page";
import { JobList, type JobsView } from "./JobList";

/** The blocks of the careers home page. The same render functions run in the editor preview and on the public site. */
type Ctx = { view?: JobsView };
type R = (p: Props, ctx: Ctx) => ReactNode;

const A = ({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) =>
  href ? (
    <a
      href={href}
      className={className}
      {...(/^https?:/.test(href) ? { rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  ) : null;
const H = ({ text }: { text?: string }) => (text ? <h2>{text}</h2> : null);
const Sec = ({ children, alt }: { children: ReactNode; alt?: boolean }) => (
  <section className={`cs-section${alt ? " alt" : ""}`}>
    <div className="cs-wrap">{children}</div>
  </section>
);
const list = (v: unknown): Props[] => (Array.isArray(v) ? (v as Props[]) : []);

export const RENDER: Record<string, R> = {
  Hero: (p) => {
    const img = safeImg(p.image);
    return (
      <section className="cs-hero">
        <div className={`cs-wrap cs-hero-grid${img ? " has-img" : ""}`}>
          <div>
            <h1>{p.title}</h1>
            {p.subtitle && <p className="lead">{p.subtitle}</p>}
            {p.ctaLabel && safeLink(p.ctaHref) && (
              <A href={safeLink(p.ctaHref)} className="cs-btn">
                {p.ctaLabel}
              </A>
            )}
          </div>
          {img && <img src={img} alt={p.alt || ""} width={800} height={500} fetchPriority="high" />}
        </div>
      </section>
    );
  },
  Text: (p) => (
    <Sec>
      <H text={p.heading} />
      {String(p.body ?? "")
        .split(/\n{2,}/)
        .filter(Boolean)
        .map((t, i) => (
          <p key={i}>{t}</p>
        ))}
    </Sec>
  ),
  Perks: (p) => (
    <Sec alt>
      <H text={p.heading} />
      <div className="cs-grid">
        {list(p.items).map((it, i) => (
          <div className="cs-card" key={i}>
            <h3>{it.title}</h3>
            <p>{it.text}</p>
          </div>
        ))}
      </div>
    </Sec>
  ),
  Values: (p) => (
    <Sec>
      <H text={p.heading} />
      <div className="cs-grid">
        {list(p.items).map((it, i) => (
          <div className="cs-card" key={i}>
            <h3>{it.title}</h3>
            <p>{it.text}</p>
          </div>
        ))}
      </div>
    </Sec>
  ),
  TeamStories: (p) => (
    <Sec alt>
      <H text={p.heading} />
      <div className="cs-grid">
        {list(p.items).map((it, i) => (
          <figure className="cs-card" key={i} style={{ margin: 0 }}>
            <blockquote className="cs-quote" style={{ margin: 0 }}>
              <p style={{ color: "inherit" }}>{it.quote}</p>
            </blockquote>
            <figcaption className="cs-person">
              {safeImg(it.photo) && (
                <img src={safeImg(it.photo)} alt="" width={48} height={48} loading="lazy" />
              )}
              <span>
                <strong>{it.name}</strong>
                <br />
                <span style={{ color: "var(--c-muted)" }}>{it.role}</span>
              </span>
            </figcaption>
          </figure>
        ))}
      </div>
    </Sec>
  ),
  Video: (p) => {
    const id = safeYoutube(p.youtubeId);
    return id ? (
      <Sec>
        <H text={p.heading} />
        <div className="cs-video">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${id}`}
            title={p.heading || p.caption || "Video"}
            loading="lazy"
            allow="encrypted-media; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        {p.caption && <p className="cs-hint">{p.caption}</p>}
      </Sec>
    ) : null;
  },
  Stats: (p) => (
    <Sec>
      <div className="cs-grid">
        {list(p.items).map((it, i) => (
          <div key={i}>
            <div className="cs-stat">{it.value}</div>
            <div style={{ color: "var(--c-muted)" }}>{it.label}</div>
          </div>
        ))}
      </div>
    </Sec>
  ),
  Faq: (p) => (
    <Sec>
      <H text={p.heading} />
      <div className="cs-faq">
        {list(p.items).map((it, i) => (
          <details key={i}>
            <summary>{it.question}</summary>
            <p>{it.answer}</p>
          </details>
        ))}
      </div>
    </Sec>
  ),
  JobList: (p, ctx) =>
    ctx.view ? (
      <JobList
        view={ctx.view}
        base="/careers"
        heading={p.heading}
        limit={Number(p.limit) || undefined}
        showFilters={p.showFilters !== false}
      />
    ) : (
      <Sec>
        <H text={p.heading || "Open roles"} />
        <p className="cs-hint">The live list of jobs appears here.</p>
      </Sec>
    ),
  Cta: (p) => (
    <Sec alt>
      <H text={p.heading} />
      {p.text && <p>{p.text}</p>}
      {p.label && safeLink(p.href) && (
        <A href={safeLink(p.href)} className="cs-btn">
          {p.label}
        </A>
      )}
    </Sec>
  ),
};

export function PageRender({ data, view }: { data: PageData; view?: JobsView }) {
  return (
    <>
      {data.content.map((b: PageBlock, i) => {
        const r = BLOCK_SPECS[b.type] ? RENDER[b.type] : undefined;
        return r ? <div key={`${b.type}-${i}`}>{r(b.props, { view })}</div> : null;
      })}
    </>
  );
}
