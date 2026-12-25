// Pro licence check through Polar's public licence-key API.
// The key is read from OPERATORKITS_LICENSE_KEY. Results are cached for 24 h
// in ~/.cache/operatorkits/, with a 7-day grace period if Polar is unreachable.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface LicenceConfig {
  product: string; // short slug, used for the cache file
  organizationId: string;
  benefitId: string;
  buyUrl: string;
}

interface Cache {
  keyHash: string;
  ok: boolean;
  checkedAt: number;
  lastOkAt?: number;
  reason?: string;
}

const DAY = 24 * 3600 * 1000;

export class Licence {
  private memo?: { ok: boolean; reason: string; at: number };
  constructor(private cfg: LicenceConfig, private key = (process.env.OPERATORKITS_LICENSE_KEY || "").trim().replace(/^\$\{.*\}$/, "")) {}

  private cacheFile() {
    const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "operatorkits");
    return { dir, file: join(dir, `${this.cfg.product}.json`) };
  }
  private readCache(): Cache | undefined {
    try {
      return JSON.parse(readFileSync(this.cacheFile().file, "utf8"));
    } catch {
      return undefined;
    }
  }
  private writeCache(c: Cache) {
    try {
      const { dir, file } = this.cacheFile();
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(c), { mode: 0o600 });
    } catch {
      /* cache is optional */
    }
  }

  /** Returns { ok, reason }. Never throws. */
  async check(): Promise<{ ok: boolean; reason: string }> {
    if (!this.key) return { ok: false, reason: "no licence key set (OPERATORKITS_LICENSE_KEY)" };
    if (this.memo && Date.now() - this.memo.at < DAY) return this.memo;
    const keyHash = createHash("sha256").update(this.key).digest("hex");
    const cached = this.readCache();
    if (cached && cached.keyHash === keyHash && Date.now() - cached.checkedAt < DAY) {
      this.memo = { ok: cached.ok, reason: cached.reason || (cached.ok ? "valid" : "invalid"), at: Date.now() };
      return this.memo;
    }
    let ok = false;
    let reason = "invalid";
    try {
      const r = await fetch("https://api.polar.sh/v1/customer-portal/license-keys/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ key: this.key, organization_id: this.cfg.organizationId }),
        signal: AbortSignal.timeout(10000),
      });
      if (r.ok) {
        const d = (await r.json()) as { status?: string; benefit_id?: string; expires_at?: string | null };
        const notExpired = !d.expires_at || Date.parse(d.expires_at) > Date.now();
        if (d.benefit_id !== this.cfg.benefitId) reason = "this key belongs to another product";
        else if (d.status !== "granted") reason = `licence ${d.status ?? "not active"} (subscription ended?)`;
        else if (!notExpired) reason = "licence expired";
        else {
          ok = true;
          reason = "valid";
        }
      } else if (r.status === 404 || r.status === 422) {
        reason = "unknown licence key";
      } else {
        throw new Error(`Polar HTTP ${r.status}`);
      }
    } catch (e) {
      // Network or Polar outage: honour a recent successful check.
      if (cached && cached.keyHash === keyHash && cached.lastOkAt && Date.now() - cached.lastOkAt < 7 * DAY) {
        this.memo = { ok: true, reason: "valid (offline grace)", at: Date.now() };
        return this.memo;
      }
      return { ok: false, reason: `could not reach the licence server (${(e as Error).message})` };
    }
    this.writeCache({ keyHash, ok, reason, checkedAt: Date.now(), lastOkAt: ok ? Date.now() : cached?.lastOkAt });
    this.memo = { ok, reason, at: Date.now() };
    return this.memo;
  }

  upsell(reason: string) {
    return (
      `This is a Pro tool. ${reason[0].toUpperCase() + reason.slice(1)}.\n\n` +
      `Get a Pro licence (monthly, cancel anytime): ${this.cfg.buyUrl}\n` +
      `Then set OPERATORKITS_LICENSE_KEY to the key from your receipt and restart the server.\n` +
      `All read-only tools keep working without a licence.`
    );
  }
}
