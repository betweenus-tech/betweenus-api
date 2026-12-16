import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PostgresStore, MemoryStore, type SqlClient } from "../src/store.js";
import { ledgerWrite, privateBalances } from "../src/ledger.js";
import { buildApp } from "../src/app.js";
import { demoAuth } from "../src/auth.js";

const person = randomUUID(),
  space = randomUUID(),
  event = randomUUID(),
  record = randomUUID();
const friend = {
  type: "addPerson",
  id: person,
  details: { name: "Sam", source: "custom", email: null, phone: null },
};
const debt = {
  type: "addRecord",
  record: {
    id: record,
    personId: person,
    name: "Sam",
    amountMinor: 800,
    date: "2026-11-11",
    currency: "AED",
    direction: "lent",
    note: "Taxi",
  },
};

const migrations = new URL("../migrations/", import.meta.url);
async function migrate(db: PGlite, through = 7) {
  for (const file of (await readdir(migrations))
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .slice(0, through)) {
    await db.exec(`BEGIN;
${await readFile(new URL(file, migrations), "utf8")}
COMMIT;`);
  }
}
function sqlStore(db: PGlite) {
  const query: SqlClient["query"] = async (sql, values) => ({
    rows: (await db.query(sql, values)).rows as never[],
  });
  return new PostgresStore({
    query,
    connect: async () => ({ query, release() {} }),
    end: () => db.close(),
  });
}

test("Postgres ledger persists changes, rejects stale writes and isolates owners", async () => {
  const db = new PGlite();
  try {
    await migrate(db);
    const store = sqlStore(db);
    const u = { id: randomUUID(), email: "user@example.org" };
    const write = (revision: number, command: unknown) =>
      store.ledger.write(u, ledgerWrite.parse({ revision, command }));
    await store.ledger.preferences(u, "dark");
    assert.deepEqual(await store.ledger.preferences(u), { appearance: "dark" });
    assert.deepEqual(
      await store.ledger.preferences({ ...u, id: randomUUID() }),
      { appearance: "system" },
    );
    await write(0, friend);
    await assert.rejects(write(0, friend), { status: 409 });
    assert.equal(
      (await store.ledger.get({ ...u, id: randomUUID() })).ledger.people.length,
      0,
    );
    await write(1, debt);
    await assert.rejects(write(1, debt), { status: 409 });
    await assert.rejects(write(2, { type: "deletePerson", id: person }), {
      status: 400,
    });
    const pay = { type: "pay", target: { recordId: record }, amountMinor: 800 };
    await assert.rejects(write(2, { ...pay, amountMinor: 801 }), {
      status: 400,
    });
    const saved = await write(2, pay);
    const undo = {
      type: "undo",
      target: pay.target,
      paymentId: saved.ledger.records[0].payments[0].id,
    };
    await write(3, undo);
    await assert.rejects(write(4, undo), { status: 400 });
    assert.equal(
      privateBalances((await store.ledger.get(u)).ledger)[0].receivableMinor,
      800,
    );
    await write(4, pay);
    await write(5, { type: "deletePerson", id: person });
    const state = await store.ledger.get(u);
    assert.equal(state.ledger.records[0].formerPersonId, person);
    assert.equal(state.ledger.records[0].payments.length, 3);
  } finally {
    await db.close();
  }
});
test("authenticated ledger commands preserve personal shares and archive behavior", async () => {
  const app = await buildApp({ store: new MemoryStore(), auth: demoAuth() });
  try {
    const url = "/v1/ledger";
    const denied = await app.inject({ url });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.headers["cache-control"], "no-store");
    for (const path of [
      url,
      "/v1/preferences",
      "/v1/currency-settings",
      "/v1/people",
      "/v1/debts",
      "/v1/vaults",
    ]) {
      const response = await app.inject({
        url: path,
        headers: { authorization: "Bearer demo-lender" },
      });
      assert.equal(response.statusCode, 200, path);
      assert.equal(response.headers["cache-control"], "no-store", path);
    }
    const cors = await app.inject({
      method: "OPTIONS",
      url,
      headers: {
        origin: "http://localhost:8081",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization,cache-control",
      },
    });
    assert.equal(cors.statusCode, 204);
    assert.match(
      String(cors.headers["access-control-allow-headers"]),
      /cache-control/i,
    );
    let revision = 0;
    const send = async (command: unknown, status = 200) => {
      const r = await app.inject({
        url: url + "/commands",
        method: "POST",
        headers: { authorization: "Bearer demo-lender" },
        payload: { revision, command },
      });
      assert.equal(r.statusCode, status, r.body);
      if (status === 200) assert.equal(r.json().revision, ++revision);
      return r.json().ledger;
    };
    await send({ ...friend, owner_id: "other" }, 400);
    await send(friend);
    await send({
      type: "addSpace",
      space: {
        id: space,
        title: "Trip",
        kind: "temporary",
        currency: "AED",
        memberIds: [person],
      },
    });
    await send({ ...debt, record: { ...debt.record, vaultId: space } }, 400);
    const expense = {
      type: "addEvent",
      id: space,
      event: {
        clientRequestId: event,
        title: "Taxi",
        currency: "AED",
        date: "2026-12-01",
        totalMinor: 7411,
        splitMode: "equal",
        participantIds: ["self", person],
        payerId: person,
        partialPayments: false,
      },
    };
    const result = await send(expense);
    assert.equal(privateBalances(result)[0].payableMinor, 3706);
    await send({ type: "deleteSpace", id: space }, 400);
    const finish = await send({ type: "archive", id: space, archived: true });
    assert.equal(finish.vaults[0].archived, false);
    const target = { vaultId: space, eventId: event, personId: "self" };
    await send({ type: "pay", target, amountMinor: 1 }, 400);
    const paid = await send({ type: "pay", target, amountMinor: 3706 });
    assert.equal(paid.vaults[0].archived, true);
    assert.deepEqual(privateBalances(paid), []);
    assert.equal(
      (await send({ type: "deleteSpace", id: space })).vaults.length,
      0,
    );
  } finally {
    await app.close();
  }
});

const owner = { id: randomUUID(), email: "fixture@example.org" };
const other = { ...owner, id: randomUUID() };
const settings = {
  mainCurrency: "AED" as const,
  rates: [
    {
      baseCurrency: "USD" as const,
      quoteCurrency: "AED" as const,
      rate: "3.6725",
      source: "suggested" as const,
      asOf: "2025-01-02T03:04:05Z",
    },
    {
      baseCurrency: "EUR" as const,
      quoteCurrency: "AED" as const,
      rate: "4.110000000000",
      source: "manual" as const,
      asOf: "2025-02-02T03:04:05.123456789Z",
    },
  ],
};
const trip = {
  type: "addSpace",
  space: {
    id: space,
    title: "Car",
    currency: "AED",
    kind: "temporary",
    memberIds: [person],
  },
};
const cost = {
  type: "addEvent",
  id: space,
  event: {
    clientRequestId: event,
    title: "Repair",
    date: "2026-10-10",
    currency: "AED",
    totalMinor: 1000,
    splitMode: "manual",
    participantIds: [person, "self"],
    payerId: person,
    allocations: [
      { participantId: "self", shareMinor: 600 },
      { participantId: person, shareMinor: 400 },
    ],
  },
  percentages: { self: "60.00", [person]: "40" },
};
const eventTarget = { vaultId: space, eventId: event, personId: "self" };
const migrate007 = async (db: PGlite) => {
  const sql = await readFile(
    new URL("007_relational_ledgers.sql", migrations),
    "utf8",
  );
  await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
};

test("007 migrates private records and exact quotes, with owner-scoped writes under the restricted API role", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE betweenus_api; CREATE ROLE anon; CREATE ROLE authenticated;
       ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon,authenticated;`);
    await migrate(db, 6);
    await db.exec(`GRANT SELECT,INSERT,UPDATE ON private_ledgers,currency_settings TO betweenus_api;
      CREATE POLICY api ON private_ledgers TO betweenus_api USING(true) WITH CHECK(true);
      CREATE POLICY api ON currency_settings TO betweenus_api USING(true) WITH CHECK(true);`);
    const old = new MemoryStore();
    const recordTarget = { recordId: record };
    let revision = 0;
    const send = async (command: unknown) =>
      old.ledger.write(
        owner,
        ledgerWrite.parse({ revision: revision++, command }),
      );
    await send(friend);
    await send(debt);
    await send(trip);
    await send(cost);
    const paid = await send({
      type: "pay",
      target: recordTarget,
      amountMinor: 200,
    });
    await send({
      type: "undo",
      target: recordTarget,
      paymentId: paid.ledger.records[0].payments[0].id,
    });
    const share = await send({
      type: "pay",
      target: eventTarget,
      amountMinor: 100,
    });
    await send({
      type: "undo",
      target: eventTarget,
      paymentId: share.ledger.vaults[0].events[0].payments.self[0].id,
    });
    const initial = await send({ type: "archive", id: space, archived: false });
    await db.query(
      "INSERT INTO private_ledgers(owner_id,revision,ledger) VALUES($1,$2,$3)",
      [owner.id, revision, JSON.stringify(initial.ledger)],
    );
    await db.query(
      "INSERT INTO currency_settings(owner_id,main_currency,rates) VALUES($1,$2,$3)",
      [owner.id, settings.mainCurrency, JSON.stringify(settings.rates)],
    );
    await migrate007(db);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await assert.rejects(db.query("SELECT * FROM private_people"), {
        code: "42501",
      });
      await assert.rejects(
        db.query("SELECT * FROM betweenus_private.ledgers"),
        { code: "42501" },
      );
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE betweenus_api");
    const store = sqlStore(db);
    assert.deepEqual(await store.ledger.get(owner), initial);
    assert.deepEqual(await store.currencySettings.get(owner), settings);
    assert.deepEqual(await store.currencySettings.get(other), {
      mainCurrency: "USD",
      rates: [],
    });
    const write = async (command: unknown) => {
      const result = await store.ledger.write(
        owner,
        ledgerWrite.parse({ revision, command }),
      );
      revision++;
      assert.deepEqual(await store.ledger.get(owner), result);
      return result.ledger;
    };
    const second = randomUUID(),
      recurring = randomUUID(),
      debtSpace = randomUUID();
    await write({ ...friend, id: second });
    await write({
      type: "editPerson",
      id: person,
      details: { name: "Samuel", phone: "+12345", email: null },
    });
    await write({ type: "setMembers", id: space, memberIds: [second, person] });
    await write({ type: "archive", id: space, archived: true });
    const closed = await write({
      type: "pay",
      target: eventTarget,
      amountMinor: 600,
    });
    assert.equal(closed.vaults[0].archived, true);
    await write({ type: "deleteSpace", id: space });
    await write({
      ...trip,
      space: { ...trip.space, id: recurring, kind: "permanent", weekday: 0 },
    });
    const weekly = {
      ...cost,
      id: recurring,
      event: {
        ...cost.event,
        participantIds: [person, second],
        payerId: "self",
        splitMode: "equal",
        allocations: undefined,
      },
      percentages: undefined,
    };
    await write(weekly);
    const target = { vaultId: recurring, eventId: event, personId: person };
    const p = await write({ type: "pay", target, amountMinor: 11 });
    await write({
      type: "undo",
      target,
      paymentId: p.vaults[0].events[0].payments[person][0].id,
    });
    const archived = await write({
      type: "archive",
      id: recurring,
      archived: true,
    });
    assert.equal(
      archived.vaults[0].events[0].payments[person][2].source,
      "archive",
    );
    await write({
      ...trip,
      space: { ...trip.space, id: debtSpace, kind: "debt", currency: "USD" },
    });
    await write({ type: "setCurrency", id: debtSpace, currency: "AED" });
    await write({
      ...debt,
      record: { ...debt.record, id: randomUUID(), vaultId: debtSpace },
    });
    const settled = await write({
      type: "archive",
      id: debtSpace,
      archived: true,
    });
    assert.equal(settled.records[0].payments[0].source, "archive");
    await write({ type: "deleteSpace", id: debtSpace });
    await write({ type: "pay", target: recordTarget, amountMinor: 800 });
    await write({ type: "deletePerson", id: person });
    // The same identifiers may be reused by another account.
    await store.ledger.write(
      other,
      ledgerWrite.parse({ revision: 0, command: { ...friend, id: second } }),
    );
    assert.equal((await store.ledger.get(other)).ledger.people.length, 1);
    await assert.rejects(
      db.query(
        "INSERT INTO private_space_members(owner_id,space_id,position,person_id) VALUES ($1,$2,1,$3)",
        [other.id, recurring, second],
      ),
      { code: "23503" },
    );
    await store.currencySettings.put(other, settings);
    await store.currencySettings.put(owner, { mainCurrency: "USD", rates: [] });
    assert.deepEqual(await store.currencySettings.get(other), settings);
    assert.deepEqual(await store.currencySettings.get(owner), {
      mainCurrency: "USD",
      rates: [],
    });
  } finally {
    await db.close();
  }
});

test("007 fails closed on unknown data and rolls back failed multi-row commands and quote replacements", async () => {
  const db = new PGlite();
  try {
    await migrate(db, 6);
    await db.query(
      "INSERT INTO private_ledgers(owner_id,revision,ledger) VALUES ($1,1,$2)",
      [
        owner.id,
        JSON.stringify({
          version: 6,
          people: [],
          vaults: [],
          records: [],
          unknown: true,
        }),
      ],
    );
    await assert.rejects(migrate007(db), /round-trip verification/);
    await db.exec("ROLLBACK");
    assert.equal(
      (
        await db.query(
          "SELECT ledger FROM private_ledgers WHERE ledger ? 'unknown'",
        )
      ).rows.length,
      1,
    );
    await db.exec("DELETE FROM private_ledgers");
    await migrate007(db);
    const store = sqlStore(db);
    const write = (revision: number, command: unknown) =>
      store.ledger.write(owner, ledgerWrite.parse({ revision, command }));
    await write(0, friend);
    const before = await write(1, trip);
    await store.currencySettings.put(owner, settings);
    await db.exec(`ALTER TABLE private_event_participants ADD CHECK (participant_id<>'self');
       ALTER TABLE private_exchange_rates ADD CHECK (rate<10);`);
    await assert.rejects(write(2, cost), { code: "23514" });
    assert.deepEqual(await store.ledger.get(owner), before);
    await assert.rejects(
      store.currencySettings.put(owner, {
        mainCurrency: "EUR",
        rates: [{ ...settings.rates[1], rate: "11" }],
      }),
      { code: "23514" },
    );
    assert.deepEqual(await store.currencySettings.get(owner), settings);
  } finally {
    await db.close();
  }
});

test(
  "network PostgreSQL serializes competing initial and subsequent private ledger writes",
  { skip: !process.env.DATABASE_URL },
  async () => {
    const pg = await import("pg");
    const store = new PostgresStore(process.env.DATABASE_URL!);
    const user = { ...owner, id: randomUUID() };
    try {
      for (const [revision, command] of [friend, debt].entries()) {
        const write = () =>
          store.ledger.write(user, ledgerWrite.parse({ revision, command }));
        const results = await Promise.allSettled([write(), write()]);
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        assert.equal(
          results.find((r) => r.status === "rejected")?.reason.status,
          409,
        );
        assert.equal((await store.ledger.get(user)).revision, revision + 1);
      }
    } finally {
      await store.close();
      const client = new pg.Client({
        connectionString: process.env.DATABASE_URL!,
      });
      await client.connect();
      try {
        for (const table of [
          "private_debts",
          "private_people",
          "private_ledgers",
        ])
          await client.query(`DELETE FROM ${table} WHERE owner_id=$1`, [
            user.id,
          ]);
      } finally {
        await client.end();
      }
    }
  },
);
