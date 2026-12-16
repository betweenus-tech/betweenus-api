import type { SqlClient } from "./store.js";
import type { Ledger, LedgerWrite } from "./ledger.js";

type Space = Ledger["vaults"][number];
type Payment = Ledger["records"][number]["payments"][number];

async function insertMembers(db: SqlClient, owner: string, space: Space) {
  if (!space.memberIds.length) return;
  await db.query(
    `INSERT INTO private_space_members(owner_id,space_id,person_id,position)
     SELECT $1,$2,id,n FROM unnest($3::uuid[]) WITH ORDINALITY AS members(id,n)`,
    [owner, space.id, space.memberIds],
  );
}

async function insertEvent(
  db: SqlClient,
  owner: string,
  space: Space,
  revision: number,
) {
  const event = space.events.at(-1)!;
  await db.query(
    `INSERT INTO private_events(owner_id,space_id,id,position,title,event_date,total_minor,currency,payer_id,split_mode,partial_payments)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      owner,
      space.id,
      event.id,
      revision,
      event.title,
      event.date,
      event.totalMinor,
      event.currency,
      event.payerId,
      event.splitMode,
      event.partialPayments,
    ],
  );
  const split = event.participants.map(({ id, name }, position) => ({
    id,
    name,
    position,
    share: event.shares[id],
    percentage: event.percentages?.[id],
  }));
  await db.query(
    `INSERT INTO private_event_participants(owner_id,event_id,participant_id,position,name,share_minor,percentage)
     SELECT $1,$2,id,position,name,share,percentage FROM jsonb_to_recordset($3)
     AS split(id text,position integer,name text,share integer,percentage text)`,
    [owner, event.id, JSON.stringify(split)],
  );
}

// Archive, pay and undo only append to histories. A single archive can
// affect many debts or shares, so insert each kind in one batch.
async function appendPayments(
  db: SqlClient,
  owner: string,
  revision: number,
  before: Ledger,
  after: Ledger,
) {
  const debts: (Payment & { debt: string })[] = [];
  const shares: (Payment & { event: string; participant: string })[] = [];
  for (const [i, debt] of after.records.entries()) {
    for (const p of debt.payments.slice(before.records[i].payments.length))
      debts.push({ ...p, debt: debt.id });
  }
  for (const [i, space] of after.vaults.entries()) {
    const prior = before.vaults[i];
    if (space.archived !== prior.archived || space.ended !== prior.ended)
      await db.query(
        "UPDATE private_spaces SET archived=$3,ended=$4 WHERE owner_id=$1 AND id=$2",
        [owner, space.id, space.archived, space.ended ?? null],
      );
    for (const [j, event] of space.events.entries()) {
      for (const [participant, history] of Object.entries(event.payments)) {
        const offset = prior.events[j].payments[participant]?.length ?? 0;
        for (const p of history.slice(offset))
          shares.push({ ...p, event: event.id, participant });
      }
    }
  }
  if (debts.length)
    await db.query(
      `INSERT INTO private_debt_payments(owner_id,debt_id,id,position,amount_minor,created_at,reverses_id,source)
       SELECT $1,debt,id,$2,"amountMinor","createdAt","reversesId",source FROM jsonb_to_recordset($3)
       AS p(debt uuid,id uuid,"amountMinor" integer,"createdAt" timestamptz,"reversesId" uuid,source text)`,
      [owner, revision, JSON.stringify(debts)],
    );
  if (shares.length)
    await db.query(
      `INSERT INTO private_event_payments(owner_id,event_id,participant_id,id,position,amount_minor,created_at,reverses_id,source)
       SELECT $1,event,participant,id,$2,"amountMinor","createdAt","reversesId",source FROM jsonb_to_recordset($3)
       AS p(event uuid,participant text,id uuid,"amountMinor" integer,"createdAt" timestamptz,"reversesId" uuid,source text)`,
      [owner, revision, JSON.stringify(shares)],
    );
}

// The caller has already validated the command and locked the owner's
// revision. Only write the affected rows, leaving unrelated history intact.
export async function writeRows(
  db: SqlClient,
  owner: string,
  revision: number,
  command: LedgerWrite["command"],
  before: Ledger,
  after: Ledger,
) {
  switch (command.type) {
    case "addPerson": {
      const p = after.people.at(-1)!;
      await db.query(
        "INSERT INTO private_people(owner_id,id,position,name,source,email,phone,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          owner,
          p.id,
          revision,
          p.name,
          p.source,
          p.email,
          p.phone,
          p.createdAt,
        ],
      );
      return;
    }
    case "editPerson": {
      const p = after.people.find((p) => p.id === command.id)!;
      await db.query(
        "UPDATE private_people SET name=$3,email=$4,phone=$5 WHERE owner_id=$1 AND id=$2",
        [owner, p.id, p.name, p.email, p.phone],
      );
      return;
    }
    case "deletePerson":
      await db.query(
        "UPDATE private_debts SET former_person_id=person_id,person_id=NULL WHERE owner_id=$1 AND person_id=$2",
        [owner, command.id],
      );
      await db.query("DELETE FROM private_people WHERE owner_id=$1 AND id=$2", [
        owner,
        command.id,
      ]);
      return;
    case "addRecord": {
      const d = after.records[0];
      await db.query(
        `INSERT INTO private_debts(owner_id,id,position,name,person_id,space_id,direction,amount_minor,currency,incurred_on,note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          owner,
          d.id,
          -revision,
          d.name,
          d.personId ?? null,
          d.vaultId ?? null,
          d.direction,
          d.amountMinor,
          d.currency,
          d.date,
          d.note,
        ],
      );
      return;
    }
    case "addSpace": {
      const v = after.vaults[0];
      await db.query(
        "INSERT INTO private_spaces(owner_id,id,position,title,kind,currency,weekday,archived,trip) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [
          owner,
          v.id,
          -revision,
          v.title,
          v.kind,
          v.currency,
          v.weekday ?? null,
          v.archived,
          v.trip ?? null,
        ],
      );
      return insertMembers(db, owner, v);
    }
    case "setMembers":
      await db.query(
        "DELETE FROM private_space_members WHERE owner_id=$1 AND space_id=$2",
        [owner, command.id],
      );
      return insertMembers(
        db,
        owner,
        after.vaults.find((v) => v.id === command.id)!,
      );
    case "setCurrency":
      await db.query(
        "UPDATE private_spaces SET currency=$3 WHERE owner_id=$1 AND id=$2",
        [owner, command.id, command.currency],
      );
      return;
    case "deleteSpace":
      await db.query("DELETE FROM private_spaces WHERE owner_id=$1 AND id=$2", [
        owner,
        command.id,
      ]);
      return;
    case "addEvent":
      return insertEvent(
        db,
        owner,
        after.vaults.find((v) => v.id === command.id)!,
        revision,
      );
    case "archive":
    case "pay":
    case "undo":
      return appendPayments(db, owner, revision, before, after);
    default:
      command satisfies never;
  }
}
