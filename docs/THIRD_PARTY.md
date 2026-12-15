# Third party software

Every dependency, its licence and how Magnet uses it. Add a row in the same change that adds the dependency. Rules:
(MIT, Apache-2.0, BSD, PostgreSQL, MPL-2.0 may be used and copied with notices; AGPL only as a separate service; never fair-code or `ee/` code).
Licences below are the ones declared by each package on npm (Oct 2026); re-check when upgrading.

## Runtime dependencies

| Dependency                                                                                    | Licence              | How it is used                                                                                                                            |
| --------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| react, react-dom                                                                              | MIT                  | UI library                                                                                                                                |
| @puckeditor/core (Puck)                                                                       | MIT                  | Page builder for the careers home page (staff editor only, loaded lazily; JSON saved in `careers_page_versions`)                          |
| qrcode                                                                                        | MIT                  | QR code (SVG) for tracked links                                                                                                           |
| @tanstack/react-start, @tanstack/react-router, @tanstack/router-core, @tanstack/router-plugin | MIT                  | Full stack framework: file routing, SSR, server routes (the API)                                                                          |
| @tanstack/react-query                                                                         | MIT                  | Client data fetching and caching (session, home counts)                                                                                   |
| nitro (dev dependency of the build)                                                           | MIT                  | Node server output (`.output/server/index.mjs`)                                                                                           |
| drizzle-orm                                                                                   | Apache-2.0           | Typed SQL and schema definitions for PostgreSQL                                                                                           |
| postgres (postgres.js)                                                                        | Unlicense            | PostgreSQL driver                                                                                                                         |
| zod                                                                                           | MIT                  | Validation of every API input                                                                                                             |
| @modelcontextprotocol/server                                                                  | Apache-2.0           | MCP server (Streamable HTTP) at /mcp                                                                                                      |
| tailwindcss, @tailwindcss/vite, tw-animate-css                                                | MIT                  | Styling and small animations                                                                                                              |
| @radix-ui/react-dialog, react-dropdown-menu, react-tooltip, react-slot                        | MIT                  | Accessible dialogs, menus, tooltips (shadcn style components)                                                                             |
| cmdk                                                                                          | MIT                  | Command palette                                                                                                                           |
| lucide-react                                                                                  | ISC                  | Icons                                                                                                                                     |
| class-variance-authority, clsx, tailwind-merge                                                | Apache-2.0, MIT, MIT | Class name helpers for the component variants                                                                                             |
| vite-tsconfig-paths                                                                           | MIT                  | `@/` import alias in Vite                                                                                                                 |
| @tanstack/react-table, @tanstack/react-virtual                                                | MIT                  | Pipeline table view (saved views, filters) and virtualised board columns and rows (2,000 cards stay fast)                                 |
| pdfjs-dist (pdf.js)                                                                           | Apache-2.0           | Resume viewer in Candidate 360, loaded only when a PDF is opened                                                                          |
| pg-boss                                                                                       | MIT                  | Postgres backed job queue: retries, backoff, cron, singleton jobs, dead letter (`src/server/queue/`)                                      |
| cron-parser                                                                                   | MIT                  | Next run times for 5 field cron schedules                                                                                                 |
| @schedule-x/calendar, events-service, react, theme-default                                    | MIT                  | Interviews calendar (week, day, month, list), loaded only on the Interviews page (`src/components/interviews/InterviewCalendar.tsx`)      |
| temporal-polyfill                                                                             | MIT                  | `Temporal` global that Schedule-X 4 reads; comes with @schedule-x/calendar (not listed in package.json on purpose, the lock file pins it) |
| cronstrue                                                                                     | MIT                  | Plain words for unusual cron expressions                                                                                                  |

## magnet-ml (Python, `ml/requirements.txt`)

| Dependency             | Licence      | How it is used                          |
| ---------------------- | ------------ | --------------------------------------- |
| fastapi                | MIT          | HTTP API of the ML service              |
| uvicorn                | BSD-3-Clause | Server for the ML service               |
| pydantic               | MIT          | Request validation (FastAPI dependency) |
| python:3.12-slim image | PSF-2.0      | Base image of the ML container          |

## Development dependencies

| Dependency                                                                                                                | Licence    | How it is used                                     |
| ------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------- |
| typescript                                                                                                                | Apache-2.0 | Type checking (`npm run typecheck`)                |
| vite, @vitejs/plugin-react                                                                                                | MIT        | Dev server and build                               |
| vitest                                                                                                                    | MIT        | Unit and API tests                                 |
| @playwright/test                                                                                                          | Apache-2.0 | End to end smoke flow and screenshots              |
| drizzle-kit                                                                                                               | MIT        | Generates SQL migrations                           |
| tsx                                                                                                                       | MIT        | Runs the TypeScript scripts (`setup`, `seed:demo`) |
| eslint, typescript-eslint, @eslint/js, eslint-plugin-react-hooks, eslint-plugin-prettier, eslint-config-prettier, globals | MIT        | Linting                                            |
| prettier                                                                                                                  | MIT        | Formatting                                         |
| @types/node, @types/react, @types/react-dom                                                                               | MIT        | Type definitions                                   |

## Services and images

| Item                                      | Licence            | How it is used                                                                                                                                                                                                            |
| ----------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ClamAV (image `clamav/clamav`)            | GPL-2.0            | Virus scan service in the production compose (used over its network socket, not linked)                                                                                                                                   |
| Caddy                                     | Apache-2.0         | Reverse proxy and automatic HTTPS on the host                                                                                                                                                                             |
| node:22-bookworm-slim image               | MIT                | Base image of the web and worker containers                                                                                                                                                                               |
| PostgreSQL 16                             | PostgreSQL licence | Database                                                                                                                                                                                                                  |
| pgvector (image `pgvector/pgvector:pg16`) | PostgreSQL licence | Vector similarity search for candidate embeddings (extension enabled in the first migration); Phase 2 part B uses its HNSW index and iterative scans (version 0.8 or newer). No new packages were added in Phase 2 part B |
| Sora, Manrope fonts (Google Fonts)        | SIL OFL 1.1        | Display and body typefaces, loaded from Google Fonts                                                                                                                                                                      |

Original code reused from an earlier project by the same author, relicensed under MIT: the Button, Dialog and Command component patterns and the token structure of `styles.css`.

## Phase 1 part B: intake (Node)

| Dependency | Licence | How it is used                                                                                                           |
| ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| fflate     | MIT     | Reads ZIP uploads (central directory first, size and ratio limits) and XLSX / DOCX / ODT files; builds fixtures in tests |

## magnet-ml (Python, `ml/`)

Base image (`ml/requirements.txt`, always installed):

| Dependency                                                  | Licence             | How it is used                                                                           |
| ----------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------- |
| fastapi, uvicorn, pydantic                                  | MIT, BSD-3, MIT     | The /parse, /scan, /redact, /health service                                              |
| pdfminer.six                                                | MIT                 | PDF text layer with colour, size and position per word (hidden text detection)           |
| pypdfium2                                                   | Apache-2.0 or BSD-3 | Renders PDF pages to check that text is really visible, and for OCR of scanned PDFs      |
| python-docx, lxml                                           | MIT, BSD-3          | DOCX reading (hidden runs, fields, comments, properties are read from the XML with lxml) |
| Pillow                                                      | HPND (MIT-CMU)      | Image loading, rotation, resizing for OCR                                                |
| pillow-heif                                                 | BSD-3               | HEIC photos from phones (uses libheif, LGPL, as a shared library)                        |
| pytesseract + Tesseract OCR (apt) + tesseract-ocr-eng, -hin | Apache-2.0          | OCR for scans and photos, English and Hindi                                              |
| striprtf                                                    | BSD-3               | RTF text                                                                                 |
| beautifulsoup4                                              | MIT                 | HTML and e-mail HTML, hidden element detection                                           |
| presidio-analyzer, presidio-anonymizer                      | MIT                 | PII redaction (/redact)                                                                  |
| spaCy + en_core_web_sm                                      | MIT, MIT            | Language model Presidio needs                                                            |
| LibreOffice Writer (apt, optional, `OFFICE=1`)              | MPL-2.0             | Legacy .doc conversion in a sandbox (timeout, memory and file limits)                    |

Heavy models (`ml/requirements-heavy.txt`, build arg `HEAVY=1`, loaded lazily, used automatically when installed):

| Dependency                              | Licence                | How it is used                                                                                           |
| --------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| docling                                 | MIT                    | Layout, tables and OCR for multi-column and scanned documents (first choice when installed) |
| llm-guard (and torch CPU, transformers) | MIT, BSD-3, Apache-2.0 | Prompt-injection scanner on top of Magnet's own English and Hindi patterns                               |

Not installed by default: Apache Tika (needs Java) and Unstructured (large). `ml/app/parsers.py` uses Unstructured as a last resort only if it is installed.
Dev only: pytest (MIT), httpx (BSD-3).

Dev tool only (not a dependency, run with npx): Lighthouse CLI (Apache-2.0) for the careers site speed check.

Assessments (Phase 3 part B): **Judge0** (AGPL-3.0) is only ever a separate service that Magnet calls over HTTP (batch submissions API); none of its code is copied or linked. It is off until an address is set in the Control Center.
No editor or whiteboard library was added: the code area and drawing board are Magnet's own components (Monaco, MIT, and Excalidraw, MIT, are the planned drop-in upgrades).

Voice pre-screen (Phase 6 part C): **LiveKit** server and **LiveKit Agents** (Apache-2.0) are used only as a separate service and a separate worker (`ml/livekit-agent`, Python: `livekit-agents`, `livekit-plugins-openai`, `livekit-plugins-silero`, all Apache-2.0). Magnet itself adds no npm dependency for it: the join token is signed with Node's `crypto`, and the call window loads `livekit-client` (Apache-2.0) from the app's own dependencies only if the owner adds it (see `docs/PRESCREEN.md`, Open). The worker has not been run against a LiveKit project from this repository.
