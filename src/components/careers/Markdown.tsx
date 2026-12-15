import type { ReactNode } from "react";
import { parseMarkdown, type Inline } from "@/lib/careers";

function inline(xs: Inline[]): ReactNode[] {
  return xs.map((x, i) =>
    x.t === "text" ? (
      x.s
    ) : x.t === "b" ? (
      <strong key={i}>{inline(x.c)}</strong>
    ) : x.t === "i" ? (
      <em key={i}>{inline(x.c)}</em>
    ) : (
      <a
        key={i}
        href={x.href}
        rel="nofollow noopener noreferrer"
        className="underline underline-offset-2"
      >
        {inline(x.c)}
      </a>
    ),
  );
}

/** Job text. Built from React elements, so nothing in it can run: HTML typed by a person is shown as plain text. */
export function Markdown({ src }: { src: string }) {
  const blocks = parseMarkdown(src);
  // the page title is the h1, so the first heading of the text is an h2 whatever level was typed
  const shift = Math.min(...blocks.map((b) => (b.t === "h" ? b.level : 9))) - 2;
  return (
    <div className="cs-prose">
      {blocks.map((b, i) =>
        b.t === "h" ? (
          b.level - (shift > 0 ? shift : 0) <= 2 ? (
            <h2 key={i}>{inline(b.c)}</h2>
          ) : b.level - (shift > 0 ? shift : 0) === 3 ? (
            <h3 key={i}>{inline(b.c)}</h3>
          ) : (
            <h4 key={i}>{inline(b.c)}</h4>
          )
        ) : b.t === "p" ? (
          <p key={i}>{inline(b.c)}</p>
        ) : b.t === "ul" ? (
          <ul key={i}>
            {b.items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ul>
        ) : (
          <ol key={i}>
            {b.items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ol>
        ),
      )}
    </div>
  );
}
