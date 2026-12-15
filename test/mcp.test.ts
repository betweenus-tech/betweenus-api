import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { supabaseAuth } from "../src/auth.js";
import { buildApp } from "../src/app.js";
import { MemoryStore } from "../src/store.js";
import { mcpOptions } from "../src/mcp.js";

test("MCP accepts only verified client-bound delegation and cannot access REST, other owners or private fields", async () => {
  const base = "https://auth.invalid",
    resource = "https://api.invalid/mcp",
    clientId = randomUUID(),
    subject = randomUUID();
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const config = mcpOptions(base, resource, clientId)!;
  config.keys = async () => publicKey;
  const store = new MemoryStore();
  const app = await buildApp({
    store,
    auth: supabaseAuth(base, "unused", config.keys),
    mcp: config,
  });
  const email = "test@example.com";
  const sign = (claims = {}) =>
    new SignJWT({
      aud: resource,
      iss: base + "/auth/v1",
      sub: subject,
      email,
      client_id: clientId,
      mcp_access: "balances:read",
      exp: Math.floor(Date.now() / 1000) + 600,
      ...claims,
    })
      .setProtectedHeader({ alg: "ES256" })
      .sign(privateKey);
  const call = (
    token: string,
    method = "tools/call",
    params: object = { name: "get_balances" },
    origin?: string,
  ) =>
    app.inject({
      url: "/mcp",
      method: "POST",
      headers: { authorization: "Bearer " + token, ...(origin && { origin }) },
      payload: { jsonrpc: "2.0", id: 1, method, params },
    });
  try {
    const res = await app.inject({ url: "/mcp" });
    assert.equal(res.statusCode, 401);
    assert.match(
      String(res.headers["www-authenticate"]),
      /https:\/\/api.invalid\/.well-known\/oauth-protected-resource\/mcp/,
    );
    assert.equal(
      (
        await app.inject({ url: "/.well-known/oauth-protected-resource/mcp" })
      ).json().resource,
      resource,
    );
    for (const claims of [
      { aud: "authenticated" },
      { aud: [resource, "authenticated"] },
      { client_id: randomUUID() },
      { mcp_access: undefined },
      { exp: 0 },
      { iss: "https://wrong.invalid" },
      { client_id: undefined },
    ])
      assert.equal((await call(await sign(claims))).statusCode, 401);
    const ordinaryAudience = await sign({
      aud: "authenticated",
      mcp_access: undefined,
    });
    assert.equal(
      (
        await app.inject({
          url: "/v1/me",
          headers: { authorization: "Bearer " + ordinaryAudience },
        })
      ).statusCode,
      401,
    );
    const token = await sign();
    assert.equal(
      (await call(token, "tools/list", {}, "https://wrong.invalid")).statusCode,
      403,
    );
    assert.equal(
      (
        await call(token, "initialize", { protocolVersion: "2025-06-18" })
      ).json().result.protocolVersion,
      "2025-06-18",
    );
    assert.equal(
      (await call(token, "tools/list")).json().result.tools.length,
      1,
    );
    assert.ok(
      (
        await call(token, "tools/call", {
          name: "get_balances",
          arguments: { userId: subject },
        })
      ).json().error,
    );
    await store.ledger.write(
      { id: subject, email },
      {
        revision: 0,
        command: {
          type: "addRecord",
          record: {
            id: randomUUID(),
            currency: "USD",
            direction: "lent",
            name: "Private friend",
            amountMinor: 1234,
            note: "Secret note",
            date: "2026-12-01",
          },
        },
      },
    );
    const data = await call(token);
    assert.equal(
      data.json().result.structuredContent.personal[0].receivableMinor,
      1234,
    );
    assert.doesNotMatch(data.body, /Secret|Private friend|example.com/);
    assert.deepEqual(
      (await call(await sign({ sub: randomUUID() }))).json().result
        .structuredContent.personal,
      [],
    );
  } finally {
    await app.close();
  }
});

test("Supabase hook keeps ordinary sessions unchanged and grants only the registered client for confirmed accounts", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFile } = await import("node:fs/promises");
  const db = new PGlite();
  try {
    const sub = randomUUID(),
      client = randomUUID(),
      email = "alice@example.com";
    await db.exec(
      "create role anon;create role authenticated;create role supabase_auth_admin; create schema auth;create table auth.users(id uuid,email text,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);",
    );
    await db.query("insert into auth.users(id,email) values($1,$2)", [
      sub,
      email,
    ]);
    const sql = await readFile(
      new URL("../deploy/mcp-access-token-hook.sql", import.meta.url),
      "utf8",
    );
    await db.exec(
      sql
        .replace("REPLACE_REGISTERED_CLIENT_UUID", client)
        .replace("REPLACE_API_HOST", "api.invalid"),
    );
    const hook = async (client_id?: string) => {
      const r = await db.query(
        "select public.betweenus_access_token($1::jsonb)->'claims' as claims",
        [
          JSON.stringify({
            claims: { email, sub, aud: "authenticated", client_id },
          }),
        ],
      );
      return r.rows[0].claims;
    };
    assert.equal((await hook(client)).mcp_access, undefined);
    await db.exec("update auth.users set email_confirmed_at=now()");
    assert.deepEqual(await hook(), { sub, email, aud: "authenticated" });
    assert.equal((await hook(randomUUID())).mcp_access, undefined);
    assert.deepEqual(await hook(client), {
      sub,
      email,
      client_id: client,
      aud: "https://api.invalid/mcp",
      mcp_access: "balances:read",
    });
  } finally {
    await db.close();
  }
});
