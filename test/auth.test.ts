import { test } from "node:test";
import assert from "node:assert/strict";
import { supabaseAuth } from "../src/auth.js";

test("real auth rejects fabricated tokens before any identity is trusted", async () => {
  const auth = supabaseAuth("https://example.supabase.co", "not-a-real-key");
  for (const token of [
    "demo-lender",
    "john@example.com",
    "e30.eyJzdWIiOiJqb2huIiwiZW1haWwiOiJqb2huQGV4YW1wbGUuY29tIn0.fake",
  ])
    await assert.rejects(auth(token), { status: 401 });
});

test("first-party verified OTP session succeeds and a missing email confirmation fails", async (t) => {
  const { generateKeyPair, SignJWT } = await import("jose");
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const issuer = "https://auth.invalid/auth/v1";
  const auth = supabaseAuth(
    "https://auth.invalid",
    "public",
    async () => publicKey,
  );
  const token = await new SignJWT({
    sub: "otp-user",
    aud: "authenticated",
    iss: issuer,
  })
    .setProtectedHeader({ alg: "ES256" })
    .setExpirationTime("5m")
    .sign(privateKey);
  let confirmed = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      assert.equal(url, issuer + "/user");
      assert.equal(
        new Headers(options.headers).get("Authorization"),
        "Bearer " + token,
      );
      return Response.json({
        id: "otp-user",
        email: "Tester@example.org",
        email_confirmed_at: confirmed ? "2026-12-16T00:00:00Z" : null,
      });
    },
  );
  await assert.rejects(auth(token), { status: 401 });
  confirmed = true;
  assert.deepEqual(await auth(token), {
    id: "otp-user",
    email: "tester@example.org",
  });
});
