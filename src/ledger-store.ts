import { writeRows } from "./ledger-sql.js";
import { transaction } from "./transaction.js";
import type { SqlPool } from "./store.js";
import { ApiError, type Identity } from "./domain.js";
import {
  applyCommand,
  emptyLedger,
  type Ledger,
  type LedgerWrite,
} from "./ledger.js";

type Snapshot = { revision: number; ledger: Ledger };
const initial = () => ({ revision: 0, ledger: emptyLedger() });
function conflict(): never {
  throw new ApiError(
    409,
    "STALE_LEDGER",
    "Records changed. Reload before making another change.",
  );
}
export class LedgerStore {
  private memory = new Map<string, Snapshot>();
  constructor(private pool?: SqlPool) {}
  private appearance = new Map<string, string>();
  async preferences(
    { id }: Identity,
    appearance?: "system" | "light" | "dark",
  ) {
    if (!this.pool) {
      if (appearance) this.appearance.set(id, appearance);
      return { appearance: this.appearance.get(id) ?? "system" };
    }
    const { rows } = await this.pool.query<{ appearance: string }>(
      appearance
        ? "INSERT INTO account_preferences (owner_id,appearance) VALUES ($1,$2) ON CONFLICT (owner_id) DO UPDATE SET appearance=excluded.appearance RETURNING appearance"
        : "SELECT appearance FROM account_preferences WHERE owner_id=$1",
      appearance ? [id, appearance] : [id],
    );
    return rows[0] ?? { appearance: "system" };
  }
  async get({ id }: Identity): Promise<Snapshot> {
    if (!this.pool) return structuredClone(this.memory.get(id) ?? initial());
    const { rows } = await this.pool.query<Snapshot>(
      "SELECT revision,ledger FROM betweenus_private.ledgers WHERE owner_id=$1",
      [id],
    );
    return rows[0] ?? initial();
  }
  async write(
    user: Identity,
    { revision, command }: LedgerWrite,
  ): Promise<Snapshot> {
    const current = await this.get(user);
    if (current.revision !== revision) conflict();
    const ledger = applyCommand(current.ledger, command);
    const next = { revision: revision + 1, ledger };
    if (!this.pool) {
      if ((this.memory.get(user.id)?.revision ?? 0) !== revision) conflict();
      this.memory.set(user.id, structuredClone(next));
      return next;
    }
    // This compare-and-swap serializes the whole command, including the
    // first write. Rollback restores both revision and rows on any failure.
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query(
        revision === 0
          ? "INSERT INTO private_ledgers(owner_id,revision) VALUES($1,1) ON CONFLICT DO NOTHING RETURNING revision"
          : "UPDATE private_ledgers SET revision=revision+1 WHERE owner_id=$1 AND revision=$2 RETURNING revision",
        revision === 0 ? [user.id] : [user.id, revision],
      );
      if (!rows.length) conflict();
      await writeRows(
        db,
        user.id,
        next.revision,
        command,
        current.ledger,
        ledger,
      );
      return next;
    });
  }
}
