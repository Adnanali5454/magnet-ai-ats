/** Environment access in one place. Read lazily so tests can change process.env. Never log values of secrets. */

export const isProduction = () => process.env.NODE_ENV === "production";

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see .env.example)");
  return url;
}

export function appUrl(): string {
  return (process.env.APP_URL ?? "http://localhost:4100").replace(/\/$/, "");
}

export const appVersion = () =>
  process.env.APP_VERSION ?? process.env.npm_package_version ?? "0.1.0";
