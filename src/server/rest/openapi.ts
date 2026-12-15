/** OpenAPI 3.1 document generated from the zod route definitions (zod 4 emits JSON Schema directly). */
import { z } from "zod";
import { appUrl, appVersion } from "../env";
import { allRoutes, API_PREFIX } from "./router";
import "./routes";

const schemaOf = (s: z.ZodType) => {
  const { ...rest } = z.toJSONSchema(s, {
    target: "draft-2020-12",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return rest;
};

const Error = {
  type: "object",
  required: ["error", "request_id"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
    },
    request_id: { type: "string" },
  },
};

export function buildOpenApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of allRoutes()) {
    const parameters: unknown[] = [...(r.path.match(/\{(\w+)\}/g) ?? [])].map((p) => ({
      name: p.slice(1, -1),
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    if (r.query) {
      const js = schemaOf(r.query) as { properties?: Record<string, unknown>; required?: string[] };
      for (const [name, schema] of Object.entries(js.properties ?? {}))
        parameters.push({
          name,
          in: "query",
          required: js.required?.includes(name) ?? false,
          schema,
        });
    }
    const dataSchema = schemaOf(r.response);
    const envelope = {
      type: "object",
      required: ["data", "request_id"],
      properties: {
        data: dataSchema,
        ...(r.list ? { next_cursor: { type: ["string", "null"] } } : {}),
        request_id: { type: "string" },
      },
    };
    (paths[r.path] ??= {})[r.method.toLowerCase()] = {
      operationId: r.operationId,
      summary: r.summary,
      tags: [r.tag],
      security: [{ bearerAuth: [r.scope] }],
      parameters,
      ...(r.body
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema: schemaOf(r.body) } },
            },
          }
        : {}),
      responses: {
        [r.method === "POST" ? "201" : "200"]: {
          description: "OK",
          content: { "application/json": { schema: envelope } },
        },
        "401": {
          description: "Missing or invalid key",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
        "403": {
          description: "Key lacks the scope",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
        "429": {
          description: "Rate limited",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Magnet API",
      version: appVersion(),
      description:
        "Magnet public REST API. Send `Authorization: Bearer <api key>`. POST requests accept an `Idempotency-Key` header. Lists use cursor pagination (`limit`, `cursor`, response `next_cursor`).",
      license: { name: "MIT", identifier: "MIT" },
    },
    servers: [{ url: `${appUrl()}${API_PREFIX}` }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "API key from Settings > Developer. Scopes: read, write.",
        },
      },
      schemas: { Error },
    },
  };
}
