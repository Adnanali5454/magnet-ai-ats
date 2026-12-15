/** Split a registry `where` ("/jobs#screening") into the parts the router wants. */
export function splitWhere(where: string): { to: string; hash?: string } {
  const [pathAndQuery, hash] = where.split("#");
  const to = pathAndQuery.split("?")[0] || "/";
  return hash ? { to, hash } : { to };
}
