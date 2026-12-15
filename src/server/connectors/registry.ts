/** One registry of connector types. Definitions register themselves from definitions/*.ts (loaded by definitions/index.ts). */
import type { ConnectorDefinition } from "./types";

const defs = new Map<string, ConnectorDefinition>();

export function registerConnector(def: ConnectorDefinition) {
  if (!/^[a-z0-9_]+$/.test(def.id)) throw new Error(`Bad connector id: ${def.id}`);
  if (defs.has(def.id)) throw new Error(`Connector already registered: ${def.id}`);
  defs.set(def.id, def);
}

export function getDefinition(id: string): ConnectorDefinition | undefined {
  return defs.get(id);
}

export function allDefinitions(): ConnectorDefinition[] {
  return [...defs.values()];
}
