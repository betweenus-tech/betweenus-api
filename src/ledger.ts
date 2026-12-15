import { randomUUID } from "node:crypto";
import { z } from "zod";
import { aggregateBalances, currencyInput, type Currency } from "./currency.js";
import { ApiError } from "./domain.js";
import { personInput, type SavedPerson } from "./directory.js";
import { calendarDate, eventInput, participantRef } from "./events.js";
import { textInput, uuidInput as id } from "./validation.js";
import { percentageShares, toBasisPoints } from "./percentages.js";

const amount = z.number().int().positive().max(1_000_000_000);
const roster = z.array(id).max(100);
const details = personInput.extend({
  email: personInput.shape.email.nullable(),
  phone: personInput.shape.phone.nullable(),
});
const record = z
  .object({
    id,
    name: textInput(100),
    personId: id.optional(),
    vaultId: id.optional(),
    direction: z.enum(["lent", "borrowed"]),
    amountMinor: amount,
    currency: currencyInput,
    date: calendarDate,
    note: z
      .string()
      .trim()
      .max(500)
      .refine((v) => !v.includes("\0")),
  })
  .strict();
const space = z
  .object({
    id,
    title: textInput(100),
    kind: z.enum(["temporary", "permanent", "debt"]),
    currency: currencyInput,
    weekday: z.number().int().min(0).max(6).optional(),
    memberIds: roster,
  })
  .strict();
const target = z.union([
  z.object({ recordId: id }).strict(),
  z.object({ vaultId: id, eventId: id, personId: participantRef }).strict(),
]);
export const ledgerWrite = z
  .object({
    revision: z.number().int().nonnegative(),
    command: z.discriminatedUnion("type", [
      z.object({ type: z.literal("addPerson"), id, details }).strict(),
      z
        .object({
          type: z.literal("editPerson"),
          id,
          details: details.omit({ source: true }),
        })
        .strict(),
      z.object({ type: z.literal("deletePerson"), id }).strict(),
      z.object({ type: z.literal("addRecord"), record }).strict(),
      z.object({ type: z.literal("addSpace"), space }).strict(),
      z
        .object({ type: z.literal("setMembers"), id, memberIds: roster })
        .strict(),
      z
        .object({ type: z.literal("setCurrency"), id, currency: currencyInput })
        .strict(),
      z
        .object({ type: z.literal("archive"), id, archived: z.boolean() })
        .strict(),
      z.object({ type: z.literal("deleteSpace"), id }).strict(),
      z
        .object({
          type: z.literal("addEvent"),
          id,
          event: eventInput,
          percentages: z.record(participantRef, z.string().max(12)).optional(),
        })
        .strict(),
      z
        .object({ type: z.literal("pay"), target, amountMinor: amount })
        .strict(),
      z.object({ type: z.literal("undo"), target, paymentId: id }).strict(),
    ]),
  })
  .strict();
export type LedgerWrite = z.infer<typeof ledgerWrite>;
type Payment = {
  id: string;
  amountMinor: number;
  createdAt: string;
  reversesId?: string;
  source?: "archive";
};
type Cost = {
  id: string;
  title: string;
  date: string;
  totalMinor: number;
  currency: Currency;
  payerId: string;
  splitMode: "equal" | "manual";
  partialPayments: boolean;
  participants: { id: string; name: string; isSelf: boolean }[];
  shares: Record<string, number>;
  percentages?: Record<string, string>;
  payments: Record<string, Payment[]>;
};
type Space = z.infer<typeof space> & {
  archived: boolean;
  events: Cost[];
  trip?: true;
  ended?: boolean;
};
type Debt = z.infer<typeof record> & {
  payments: Payment[];
  formerPersonId?: string;
};
export type Ledger = {
  version: 5;
  people: SavedPerson[];
  records: Debt[];
  vaults: Space[];
};
export const emptyLedger = (): Ledger => ({
  version: 5,
  people: [],
  records: [],
  vaults: [],
});

function check(value: unknown, message: string): asserts value {
  if (!value) throw new ApiError(400, "INVALID_COMMAND", message);
}
const due = (total: number, history: Payment[] = []) =>
  history.reduce((left, p) => left - p.amountMinor, total);
const unpaid = (event: Cost, who: string) =>
  who === event.payerId ? 0 : due(event.shares[who] ?? 0, event.payments[who]);
const settled = (space: Space) =>
  space.events.every((e) => e.participants.every((p) => unpaid(e, p.id) === 0));
function payment(amountMinor: number): Payment {
  return { id: randomUUID(), createdAt: new Date().toISOString(), amountMinor };
}
function settle(total: number, history: Payment[]) {
  const left = due(total, history);
  if (left) history.push({ ...payment(left), source: "archive" });
}
function changePayment(
  ledger: Ledger,
  c: Extract<LedgerWrite["command"], { type: "pay" | "undo" }>,
) {
  const t = c.target;
  let history: Payment[],
    total: number,
    partial = true,
    space: Space | undefined;
  if ("recordId" in t) {
    const r = ledger.records.find((r) => r.id === t.recordId);
    check(r, "Debt not found.");
    space = ledger.vaults.find((v) => v.id === r.vaultId);
    total = r.amountMinor;
    history = r.payments;
  } else {
    space = ledger.vaults.find((v) => v.id === t.vaultId);
    const event = space?.events.find((e) => e.id === t.eventId);
    check(
      event &&
        t.personId !== event.payerId &&
        Object.hasOwn(event.shares, t.personId),
      "Invalid repayment participant.",
    );
    total = event.shares[t.personId];
    history = event.payments[t.personId] ??= [];
    partial = event.partialPayments;
  }
  check(!space?.archived, "Reactivate this space first.");
  if (c.type === "pay") {
    const left = due(total, history);
    check(
      c.amountMinor <= left && (partial || c.amountMinor === left),
      "Invalid repayment amount.",
    );
    history.push(payment(c.amountMinor));
  } else {
    const original = history.find((p) => p.id === c.paymentId);
    check(
      original &&
        original.amountMinor > 0 &&
        !history.some((p) => p.reversesId === original.id),
      "Payment cannot be undone.",
    );
    history.push({
      ...payment(-original.amountMinor),
      reversesId: original.id,
    });
  }
  if (space?.ended) space.archived = settled(space);
}

function addCost(
  l: Ledger,
  v: Space,
  c: Extract<LedgerWrite["command"], { type: "addEvent" }>,
) {
  const e = c.event;
  check(
    v.kind !== "debt" && v.currency === e.currency,
    "Use a matching event space and currency.",
  );
  const participants = e.participantIds.map((id) => {
    const name =
      id === "self" ? "You" : l.people.find((p) => p.id === id)?.name;
    check(name, "Unknown participant.");
    return { id, name, isSelf: id === "self" };
  });
  const n = participants.length;
  const amounts = participants.map(
    (_, i) =>
      e.allocations?.[i].shareMinor ??
      Math.floor(e.totalMinor / n) + Number(i < e.totalMinor % n),
  );
  if (c.percentages) {
    const pct = c.percentages;
    check(
      v.trip && e.splitMode === "manual" && Object.keys(pct).length === n,
      "Invalid percentage split.",
    );
    try {
      const expected = percentageShares(
        e.totalMinor,
        participants.map((p) => toBasisPoints(pct[p.id])),
      );
      check(
        expected.every((a, i) => a === amounts[i]),
        "Invalid allocations.",
      );
    } catch {
      throw new ApiError(
        400,
        "INVALID_SPLIT",
        "Check percentages and amounts.",
      );
    }
  }
  v.events.push({
    id: e.clientRequestId,
    title: e.title,
    date: e.date,
    currency: e.currency,
    totalMinor: e.totalMinor,
    payerId: e.payerId,
    splitMode: e.splitMode,
    partialPayments: e.partialPayments ?? true,
    participants,
    shares: Object.fromEntries(participants.map((p, i) => [p.id, amounts[i]])),
    ...(c.percentages && { percentages: c.percentages }),
    payments: {},
  });
}

// Only the API constructs snapshots. No client-supplied owner, balances or payment history.
export function applyCommand(previous: Ledger, c: LedgerWrite["command"]) {
  const l = structuredClone(previous);
  function fresh(id: string) {
    check(
      !l.people.some((p) => p.id === id) &&
        !l.records.some((r) => r.id === id || r.formerPersonId === id) &&
        !l.vaults.some(
          (v) =>
            v.id === id ||
            v.events.some(
              (e) => e.id === id || e.participants.some((p) => p.id === id),
            ),
        ),
      "Identifier already used.",
    );
  }
  function members(ids: string[]) {
    check(
      new Set(ids).size === ids.length &&
        ids.every((id) => l.people.some((p) => p.id === id)),
      "Choose distinct saved people.",
    );
  }
  switch (c.type) {
    case "addPerson":
      fresh(c.id);
      l.people.push({
        ...c.details,
        id: c.id,
        createdAt: new Date().toISOString(),
        email: c.details.email ?? null,
        phone: c.details.phone ?? null,
      });
      break;
    case "editPerson": {
      const p = l.people.find((p) => p.id === c.id);
      check(p, "Person not found.");
      Object.assign(p, c.details);
      break;
    }
    case "deletePerson": {
      check(
        l.people.some((p) => p.id === c.id),
        "Person not found.",
      );
      for (const r of l.records)
        if (r.personId === c.id) {
          check(!due(r.amountMinor, r.payments), "Settle this debt first.");
          r.formerPersonId = r.personId;
          delete r.personId;
        }
      for (const v of l.vaults) {
        for (const e of v.events)
          check(
            !(e.payerId === "self" && unpaid(e, c.id)) &&
              !(e.payerId === c.id && unpaid(e, "self")),
            "Settle this expense first.",
          );
        v.memberIds = v.memberIds.filter((id) => id !== c.id);
      }
      l.people = l.people.filter((p) => p.id !== c.id);
      break;
    }
    case "addRecord": {
      const r = c.record;
      fresh(r.id);
      if (r.personId) members([r.personId]);
      if (r.vaultId)
        check(
          l.vaults.some(
            (v) =>
              v.id === r.vaultId &&
              !v.archived &&
              v.kind === "debt" &&
              v.currency === r.currency,
          ),
          "Invalid debt space.",
        );
      l.records.unshift({ ...r, payments: [] });
      break;
    }
    case "addSpace": {
      const v = c.space;
      fresh(v.id);
      members(v.memberIds);
      check(
        v.weekday === undefined || v.kind === "permanent",
        "Only recurring spaces have weekdays.",
      );
      l.vaults.unshift({
        ...v,
        ...(v.kind === "temporary" && { trip: true as const }),
        archived: false,
        events: [],
      });
      break;
    }
    case "pay":
    case "undo":
      changePayment(l, c);
      break;
    default: {
      const v = l.vaults.find((v) => v.id === c.id);
      check(v, "Space not found.");
      if (c.type === "deleteSpace") {
        check(v.archived, "Archive this space first.");
        l.vaults = l.vaults.filter((s) => s !== v);
        l.records = l.records.filter((r) => r.vaultId !== v.id);
      } else if (c.type === "archive") {
        if (v.trip) {
          v.ended = c.archived;
          v.archived = c.archived && settled(v);
        } else {
          if (c.archived) {
            for (const r of l.records)
              if (r.vaultId === v.id) settle(r.amountMinor, r.payments);
            for (const e of v.events)
              for (const p of e.participants)
                if (unpaid(e, p.id))
                  settle(e.shares[p.id], (e.payments[p.id] ??= []));
          }
          v.archived = c.archived;
        }
      } else {
        check(!v.archived && !v.ended, "Reactivate this space first.");
        if (c.type === "setMembers") {
          members(c.memberIds);
          v.memberIds = c.memberIds;
        } else if (c.type === "setCurrency") {
          check(
            !v.events.length && !l.records.some((r) => r.vaultId === v.id),
            "Space currency is locked.",
          );
          v.currency = c.currency;
        } else {
          fresh(c.event.clientRequestId);
          addCost(l, v, c);
        }
      }
    }
  }
  return l;
}

export function privateBalances(l: Ledger) {
  const active = new Set(l.vaults.filter((v) => !v.archived).map((v) => v.id));
  const rows = l.records
    .filter((r) => !r.vaultId || active.has(r.vaultId))
    .map((r) => {
      const left = due(r.amountMinor, r.payments);
      return {
        currency: r.currency,
        receivableMinor: r.direction === "lent" ? left : 0,
        payableMinor: r.direction === "borrowed" ? left : 0,
      };
    });
  for (const v of l.vaults)
    if (!v.archived)
      for (const e of v.events) {
        const mine = e.payerId === "self";
        rows.push({
          currency: v.currency,
          receivableMinor: mine
            ? e.participants.reduce((s, p) => s + unpaid(e, p.id), 0)
            : 0,
          payableMinor: mine ? 0 : unpaid(e, "self"),
        });
      }
  return rows.length ? aggregateBalances(rows) : [];
}
