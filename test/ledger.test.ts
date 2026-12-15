import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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

test("Postgres ledger persists changes, rejects stale or overlapping writes and isolates owners", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(
        new URL("../migrations/006_private_ledgers.sql", import.meta.url),
        "utf8",
      ),
    );
    const query: SqlClient["query"] = async (sql, values) => ({
      rows: (await db.query(sql, values)).rows as never[],
    });
    const store = new PostgresStore({
      query,
      connect: async () => ({ query, release() {} }),
      end: () => db.close(),
    });
    const u = { id: randomUUID(), email: "user@example.org" };
    const write = (revision: number, command: unknown) =>
      store.ledger.write(u, ledgerWrite.parse({ revision, command }));
    await store.ledger.preferences(u, "dark");
    assert.deepEqual(await store.ledger.preferences(u), { appearance: "dark" });
    assert.deepEqual(
      await store.ledger.preferences({ ...u, id: randomUUID() }),
      { appearance: "system" },
    );
    const writes = await Promise.allSettled([
      write(0, friend),
      write(0, friend),
    ]);
    assert.equal(writes.filter((r) => r.status === "fulfilled").length, 1);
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
    assert.equal((await app.inject({ url })).statusCode, 401);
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
