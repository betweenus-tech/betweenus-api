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
      "SELECT revision,ledger FROM private_ledgers WHERE owner_id=$1",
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
    // Compare-and-swap also covers concurrent first writes and lost responses.
    const { rows } = await this.pool.query<Snapshot>(
      revision === 0
        ? "INSERT INTO private_ledgers(owner_id,ledger,revision) VALUES($1,$2,1) ON CONFLICT DO NOTHING RETURNING revision,ledger"
        : "UPDATE private_ledgers SET ledger=$2,revision=revision+1 WHERE owner_id=$1 AND revision=$3 RETURNING revision,ledger",
      revision === 0 ? [user.id, ledger] : [user.id, ledger, revision],
    );
    return rows[0] ?? conflict();
  }
}
