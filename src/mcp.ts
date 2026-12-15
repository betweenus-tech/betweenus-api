import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { balances, email, type Identity } from "./domain.js";
import { privateBalances } from "./ledger.js";
import type { Store } from "./store.js";

export type McpOptions = {
  issuer: string;
  resource: string;
  clientId: string;
  keys: JWTVerifyGetKey;
};
export function mcpOptions(
  base: string,
  resource?: string,
  clientId?: string,
): McpOptions | undefined {
  if (!resource && !clientId) return;
  if (!resource || !clientId)
    throw new Error("Configure both MCP_RESOURCE_URL and MCP_CLIENT_ID.");
  const url = new URL(resource);
  if (
    url.protocol !== "https:" ||
    resource !== url.origin + "/mcp" ||
    !z.string().uuid().safeParse(clientId).success
  )
    throw new Error(
      "MCP requires a canonical https://host/mcp URL and registered client UUID.",
    );
  const issuer = base.replace(/\/$/, "") + "/auth/v1";
  return {
    issuer,
    resource,
    clientId,
    keys: createRemoteJWKSet(new URL(issuer + "/.well-known/jwks.json")),
  };
}

// Delegated tokens never pass through to the REST API or another resource.
async function verify(token: string, config: McpOptions): Promise<Identity> {
  const { payload: p } = await jwtVerify(token, config.keys, {
    issuer: config.issuer,
    audience: config.resource,
    algorithms: ["ES256", "RS256"],
    requiredClaims: ["exp", "sub", "client_id", "email"],
  });
  if (
    p.aud !== config.resource ||
    p.client_id !== config.clientId ||
    p.mcp_access !== "balances:read" ||
    p.is_anonymous === true
  )
    throw new Error("Delegation required");
  return { id: z.string().uuid().parse(p.sub), email: email.parse(p.email) };
}

const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.unknown()).optional(),
});
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const tool = {
  name: "get_balances",
  description:
    "Read your private ledger, confirmed requests and shared space balances by currency in minor units. Positive receivable is owed to you. Positive payable is what you owe.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
};
export function registerMcp(
  app: FastifyInstance,
  config: McpOptions,
  store: Store,
  origins: string[],
) {
  const metadata = "/.well-known/oauth-protected-resource/mcp";
  const discovery = new URL(metadata, config.resource).href;
  app.get(metadata, async () => ({
    resource: config.resource,
    authorization_servers: [config.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "email"],
  }));
  // Stateless Streamable HTTP with JSON responses. No SSE stream or sessions.
  app.route({
    url: "/mcp",
    method: ["GET", "POST"],
    handler: async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (req.headers.origin && !origins.includes(req.headers.origin))
        return reply.code(403).send();
      let user: Identity;
      try {
        const match = /^Bearer ([^\s]+)$/i.exec(
          req.headers.authorization ?? "",
        );
        if (!match) throw new Error();
        user = await verify(match[1], config);
      } catch {
        return reply
          .header(
            "WWW-Authenticate",
            `Bearer resource_metadata="${discovery}", scope="openid email"`,
          )
          .code(401)
          .send({ error: "invalid_token" });
      }
      if (req.method !== "POST")
        return reply.header("Allow", "POST").code(405).send();
      const version = req.headers["mcp-protocol-version"];
      if (version && !versions.includes(String(version)))
        return reply.code(400).send({ error: "Unsupported MCP version" });
      const parsed = envelope.safeParse(req.body);
      if (!parsed.success)
        return reply.code(400).send({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid request" },
        });
      const { method, id, params } = parsed.data;
      if (id === undefined) return reply.code(202).send();
      const result = (result: unknown) => ({ jsonrpc: "2.0", id, result });
      const error = (code: number, message: string) => ({
        jsonrpc: "2.0",
        id,
        error: { code, message },
      });
      switch (method) {
        case "initialize": {
          const requested = params?.protocolVersion;
          if (typeof requested !== "string")
            return error(-32602, "Protocol version required");
          return result({
            protocolVersion: versions.includes(requested)
              ? requested
              : versions[0],
            capabilities: { tools: {} },
            serverInfo: { name: "betweenus", version: "1.0.0" },
          });
        }
        case "ping":
          return result({});
        case "tools/list":
          return result({ tools: [tool] });
        case "tools/call": {
          if (
            params?.name !== tool.name ||
            !z
              .object({})
              .strict()
              .safeParse(params.arguments === undefined ? {} : params.arguments)
              .success
          )
            return error(-32602, "Expected get_balances without arguments");
          try {
            const [personal, debts, spaces] = await Promise.all([
              store.ledger.get(user),
              store.listFor(user),
              store.events.balances(user),
            ]);
            const data = {
              personal: privateBalances(personal.ledger),
              confirmed: balances(debts, user),
              sharedSpaces: spaces,
            };
            return result({
              content: [{ type: "text", text: JSON.stringify(data) }],
              structuredContent: data,
            });
          } catch {
            return error(-32603, "Internal error");
          }
        }
        default:
          return error(-32601, "Method not found");
      }
    },
  });
}
