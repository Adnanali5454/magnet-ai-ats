import { Link } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import type { PublicSite } from "@/server/careers/public-data";

/** Black or white text, whichever reads better on the accent colour (keeps buttons at AA contrast whatever colour is chosen). */
export function onAccent(hex: string): string {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (L + 0.05) >= (L + 0.05) / 0.05 ? "#ffffff" : "#111827";
}

/** The public shell: no staff navigation, no login. One skip link, one header, one footer with the grievance contact. */
export function CareersLayout({ site, children }: { site: PublicSite; children: ReactNode }) {
  const style = {
    "--c-accent": site.accent,
    "--c-on-accent": onAccent(site.accent),
  } as CSSProperties;
  return (
    <div className="cs-root" style={style}>
      <a href="#main" className="cs-skip">
        Skip to the main content
      </a>
      <header className="cs-header">
        <div className="cs-wrap cs-header-in">
          <Link to="/careers" className="cs-brand">
            {site.logoUrl ? (
              <img src={site.logoUrl} alt="" width={32} height={32} />
            ) : (
              <span className="cs-mark" aria-hidden="true">
                {site.companyName.slice(0, 1)}
              </span>
            )}
            <span>{site.companyName}</span>
            <span className="cs-brand-sub">Careers</span>
          </Link>
          <nav aria-label="Careers">
            <Link to="/careers/jobs" className="cs-link">
              All jobs
            </Link>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="cs-footer">
        <div className="cs-wrap">
          <p>
            {site.companyName} is an equal opportunity employer. We consider every application on
            skills and experience.
          </p>
          <p>
            Questions about your data or this site? Write to{" "}
            <a href={`mailto:${site.grievanceEmail}`} className="cs-link">
              {site.grievanceEmail}
            </a>
            . We keep inactive candidate data for 5 years, then anonymise it.
          </p>
        </div>
      </footer>
    </div>
  );
}
