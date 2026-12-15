import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { supabaseAuth } from "../src/auth.js";
import { buildApp } from "../src/app.js";
import { MemoryStore } from "../src/store.js";
import { mcpOptions } from "../src/mcp.js";

async function mcpFixture() {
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
    id: string | number = 1,
  ) =>
    app.inject({
      url: "/mcp",
      method: "POST",
      headers: { authorization: "Bearer " + token, ...(origin && { origin }) },
      payload: { jsonrpc: "2.0", id, method, params },
    });
  return { app, store, sign, call, subject, email, resource };
}

test("MCP accepts only verified client-bound delegation and cannot access REST, other owners or private fields", async () => {
  const { app, store, sign, call, subject, email, resource } =
    await mcpFixture();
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

test("get_balances correlates a failed ledger read without leaking partial data and allows retry", async (t) => {
  const { app, store, sign, call } = await mcpFixture();
  t.after(() => app.close());
  const token = await sign();
  t.mock.method(
    store.ledger,
    "get",
    async () => {
      throw new Error("Private database detail");
    },
    { times: 1 },
  );
  const failed = await call(
    token,
    "tools/call",
    { name: "get_balances" },
    undefined,
    "balance-42",
  );
  assert.equal(failed.statusCode, 200);
  assert.deepEqual(failed.json(), {
    jsonrpc: "2.0",
    id: "balance-42",
    error: { code: -32603, message: "Internal error" },
  });
  const retry = (await call(token)).json();
  assert.equal(retry.id, 1);
  assert.deepEqual(retry.result.structuredContent.personal, []);
});

test("Supabase hook minimizes delegated issuance and refresh while preserving first-party sessions", async () => {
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
    const protocol = {
      iss: "https://auth.invalid/auth/v1",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      role: "authenticated",
      aal: "aal1",
      session_id: randomUUID(),
      is_anonymous: false,
      sub,
      email,
    };
    const profile = {
      ...protocol,
      aud: "authenticated",
      phone: "+15550101001",
      user_metadata: { full_name: "Synthetic User" },
      app_metadata: { providers: ["email"] },
      amr: [{ method: "otp" }],
      future_profile_field: "private",
    };
    const hook = async (
      authentication_method: string,
      claims: object,
      client_id?: string,
    ) => {
      const r = await db.query(
        "select public.betweenus_access_token($1::jsonb) as result",
        [
          JSON.stringify({
            user_id: sub,
            authentication_method,
            claims,
            client_id,
          }),
        ],
      );
      return r.rows[0].result;
    };
    const issuance = "oauth_provider/authorization_code";
    const refresh = "token_refresh";
    const delegated = { ...profile, client_id: client, scope: "openid email" };
    const denied = { error: { http_code: 403, message: "Delegation denied" } };
    assert.deepEqual(await hook(issuance, delegated), denied);
    await db.exec("update auth.users set email_confirmed_at=now()");
    for (const method of ["otp", refresh]) {
      assert.deepEqual(await hook(method, profile), { claims: profile });
    }
    const expected = {
      ...protocol,
      phone: "",
      client_id: client,
      scope: "openid email",
      aud: "https://api.invalid/mcp",
      mcp_access: "balances:read",
    };
    assert.deepEqual(await hook(issuance, delegated), { claims: expected });
    const exp = protocol.exp + 300;
    assert.deepEqual(
      await hook(refresh, {
        ...delegated,
        exp,
        phone: "+15550101002",
        user_metadata: { nickname: "Updated" },
      }),
      { claims: { ...expected, exp } },
    );
    assert.deepEqual(
      await hook(issuance, { ...profile, scope: "email" }, client),
      {
        claims: { ...expected, scope: "email" },
      },
    );
    assert.deepEqual(await hook(issuance, profile), denied);
    assert.deepEqual(await hook(refresh, delegated, randomUUID()), denied);
    for (const override of [
      { client_id: randomUUID(), mcp_access: "balances:read" },
      { email: "other@example.com" },
      { is_anonymous: true },
      { scope: undefined },
      { scope: "openid" },
      { scope: "openid email profile" },
      { scope: "email phone" },
    ]) {
      assert.deepEqual(
        await hook(refresh, { ...delegated, ...override }),
        denied,
      );
    }
    await db.exec(
      "update auth.users set banned_until = now() + interval '1 hour'",
    );
    assert.deepEqual(await hook(refresh, delegated), denied);
    await db.exec(
      "update auth.users set banned_until = null, deleted_at = now()",
    );
    assert.deepEqual(await hook(refresh, delegated), denied);
  } finally {
    await db.close();
  }
});
