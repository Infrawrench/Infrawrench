import type { D1Database } from "@cloudflare/workers-types";
import { campaign, phase, type Product, type Status } from "./campaign";

export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function opaque() {
  return crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
}

export async function digest(text: string) {
  const data = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, "0")).join("");
}

export function contact(value: unknown) {
  const email = typeof value === "string" ? value.trim() : "";
  if (
    email.length > 254 ||
    !/^[^\s@<>,;:\x00-\x1f]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)
  ) {
    throw new Refusal(400, "Enter a valid email address.");
  }
  return email;
}

export function identity(email: string) {
  const [user, host] = email.toLowerCase().split("@");
  // Gmail delivers these spellings to the same mailbox. Other providers
  // may treat dots and plus signs literally.
  const canonical =
    host === "gmail.com" || host === "googlemail.com"
      ? user!.split("+")[0]!.replaceAll(".", "") + "@gmail.com"
      : email.toLowerCase();
  return digest("ny26\u0000" + canonical);
}

export type Visit = {
  id: string;
  email: string | null;
  accepted_at: number | null;
  expires_at: number;
  participant: string | null;
  receipt: string | null;
};
type Progress = {
  active_ms: number;
  infrawrench_ms: number;
  ombud_ms: number;
  desktop_ms: number;
};

export function visitById(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM visits WHERE id=?").bind(id).first<Visit>();
}

export async function statusFor(db: D1Database, visit: Visit | null, now: number): Promise<Status> {
  const progress = visit?.participant
    ? await db
        .prepare("SELECT * FROM progress WHERE participant=?")
        .bind(visit.participant)
        .first<Progress>()
    : null;
  const linked = visit
    ? await db
        .prepare(
          "SELECT DISTINCT product FROM devices WHERE visit=? AND last_seen IS NOT NULL AND detached=0",
        )
        .bind(visit.id)
        .all<{ product: Product }>()
    : null;
  return {
    now,
    phase: phase(now),
    started: !!visit?.participant && !!visit.accepted_at,
    signedIn: !!visit?.email,
    email: visit?.email ?? "",
    entered: !!visit?.receipt,
    receipt: visit?.receipt ?? "",
    activeMs: progress?.active_ms ?? 0,
    infrawrenchMs: progress?.infrawrench_ms ?? 0,
    ombudMs: progress?.ombud_ms ?? 0,
    desktopMs: progress?.desktop_ms ?? 0,
    linked: linked?.results.map((r) => r.product) ?? [],
  };
}

// Only the app host can mint a short-lived proof, after validating WorkOS.
// No WorkOS credentials ever leave the application host.
export async function makeProof(db: D1Database, email: string, now: number) {
  const proof = opaque();
  await db.batch([
    db.prepare("DELETE FROM signins WHERE expires_at<=?").bind(now),
    db
      .prepare("INSERT INTO signins(id,email,expires_at) VALUES(?,?,?)")
      .bind(await digest(proof), email, now + 60_000),
  ]);
  return proof;
}

export async function consumeProof(db: D1Database, proof: unknown, now: number) {
  if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof))
    throw new Refusal(401, "Sign in with WorkOS to continue.");
  const email = await db
    .prepare("DELETE FROM signins WHERE id=? AND expires_at>? RETURNING email")
    .bind(await digest(proof), now)
    .first<string>("email");
  if (!email) throw new Refusal(401, "Sign in with WorkOS to continue.");
  return email;
}

export async function beginVisit(db: D1Database, email: string | null, now: number) {
  const token = opaque();
  const id = await digest(token);
  const participant = email ? await identity(email) : null;
  const expires_at = Math.min(now + 12 * 60 * 60_000, campaign.closes + 7 * 86_400_000);
  // A returning verified user can resume across devices. A free entry never
  // reveals an existing receipt or any progress for a typed address.
  const visit = await db
    .prepare(
      `INSERT INTO visits (id,participant,email,expires_at,accepted_at,receipt)
    VALUES (?,?,?,?,
      (SELECT MAX(accepted_at) FROM visits WHERE participant=?),
      (SELECT receipt FROM entries WHERE participant=?))
    RETURNING *`,
    )
    .bind(id, participant, email, expires_at, participant, participant)
    .first<Visit>();
  if (!visit) throw new Error("Session unavailable.");
  return { token, visit };
}

export async function accept(db: D1Database, visit: Visit, now: number) {
  if (!visit.participant || !visit.email) throw new Refusal(401, "Sign in with WorkOS first.");
  if (visit.receipt) throw new Refusal(409, "You’re already in the draw.");
  await db
    .prepare("UPDATE visits SET accepted_at=? WHERE participant=? AND receipt IS NULL")
    .bind(now, visit.participant)
    .run();
  return { ...visit, accepted_at: now };
}

export async function pair(db: D1Database, visit: Visit, product: Product, now: number) {
  if (visit.receipt) throw new Refusal(409, "Your entry is already in the draw.");
  if (!visit.accepted_at || !visit.participant)
    throw new Refusal(403, "Start the challenge first.");
  const code = opaque();
  await db.batch([
    db
      .prepare("DELETE FROM links WHERE expires_at<=? OR (visit=? AND product=?)")
      .bind(now, visit.id, product),
    db
      .prepare("INSERT INTO links (id,visit,product,expires_at) VALUES (?,?,?,?)")
      .bind(await digest(code), visit.id, product, now + 120_000),
  ]);
  return code;
}

export async function redeem(db: D1Database, code: string, product: Product, now: number) {
  const visit = await db
    .prepare("DELETE FROM links WHERE id=? AND product=? AND expires_at>? RETURNING visit")
    .bind(await digest(code), product, now)
    .first<string>("visit");
  if (!visit) throw new Refusal(410, "That link expired. Return to the giveaway to start again.");
  const token = opaque();
  await db
    .prepare("INSERT INTO devices (id, visit, product) VALUES (?,?,?)")
    .bind(await digest(token), visit, product)
    .run();
  return token;
}

// The device sends no duration or timestamp. Only adjacent, signed-in pulses
// count. A single cursor, advanced in SQL, prevents overlapping tabs, links
// or devices from adding the same time twice.
export async function recordActivity(
  db: D1Database,
  device: string,
  product: Product,
  participant: string,
  now: number,
  resume: boolean,
) {
  const byDevice = "(SELECT visit FROM devices WHERE id=? AND product=? AND detached=0)";
  const deviceArgs = [device, product];
  const delta = `CASE WHEN ?=1 OR ? - last_ms NOT BETWEEN 1 AND 30000 THEN 0
    ELSE MIN(? - last_ms, ${campaign.targetMs} - active_ms) END`;
  const args = [resume ? 1 : 0, now, now];
  const column = { ombud: "ombud_ms", infrawrench: "infrawrench_ms", desktop: "desktop_ms" }[
    product
  ];
  const steps = await db.batch<{ active_ms: number }>([
    db
      .prepare(
        `UPDATE devices SET last_seen=? WHERE id=? AND product=? AND detached=0
      AND visit IN (SELECT id FROM visits WHERE participant=? AND accepted_at IS NOT NULL AND receipt IS NULL)`,
      )
      .bind(now, ...deviceArgs, participant),
    db
      .prepare(
        `INSERT INTO progress (participant,last_ms)
      SELECT participant, ? FROM visits WHERE id=${byDevice} AND participant=? AND accepted_at IS NOT NULL AND receipt IS NULL
      ON CONFLICT(participant) DO UPDATE SET
        active_ms = active_ms + ${delta},
        ${column} = ${column} + ${delta},
        last_ms = MAX(last_ms,excluded.last_ms)
      RETURNING active_ms`,
      )
      .bind(now, ...deviceArgs, participant, ...args, ...args),
  ]);
  const row = steps[1]?.results[0];
  if (!row) throw new Refusal(409, "Use the same sign-in email as your giveaway account.");
  return Number(row.active_ms);
}

export async function enter(
  db: D1Database,
  visit: Visit,
  route: "free" | "activity",
  email: string,
  feedback: string,
  now: number,
  client: { ip: string | null; userAgent: string | null } | null = null,
) {
  if (visit.receipt) return visit.receipt;
  if (feedback.length > 1200 || feedback.includes("\0"))
    throw new Refusal(400, "Keep feedback to 1,200 characters or fewer.");
  const participant = await identity(email);
  if (visit.participant && visit.participant !== participant) {
    throw new Refusal(400, "Use your WorkOS email or sign out before entering with another email.");
  }
  const receipt = crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
  const result = await db.batch<{ receipt: string }>([
    // A single submission across either method. Another request can neither
    // edit the original entry nor get an additional ticket or feedback slot.
    db
      .prepare(
        `INSERT INTO entries (participant,receipt,contact,route,accepted_at,entered_at,rules_version,ip,user_agent)
        SELECT ?,?,?,?,?,?,?,?,? FROM visits
        WHERE id=? AND receipt IS NULL AND (participant IS NULL OR participant=?)
          AND (?='free' OR (accepted_at IS NOT NULL AND participant=? AND EXISTS(
            SELECT 1 FROM progress WHERE participant=? AND active_ms>=?)))
          AND NOT EXISTS(SELECT 1 FROM draws)
        ON CONFLICT(participant) DO NOTHING`,
      )
      .bind(
        participant,
        receipt,
        email,
        route,
        now,
        now,
        campaign.rules,
        route === "free" ? (client?.ip ?? null) : null,
        route === "free" ? (client?.userAgent ?? null) : null,
        visit.id,
        participant,
        route,
        participant,
        participant,
        campaign.targetMs,
      ),
    db
      .prepare(
        `INSERT INTO feedback(message) SELECT ? WHERE length(?)>0
        AND EXISTS (SELECT 1 FROM entries WHERE receipt=? AND participant=?)`,
      )
      .bind(feedback, feedback, receipt, participant),
    // The receipt is a submission acknowledgement, never a credential.
    // A free entry cannot be used to look up another person's activity.
    db
      .prepare(
        `UPDATE visits SET receipt=? WHERE id=? AND receipt IS NULL
        AND (participant IS NULL OR participant=?) AND EXISTS(SELECT 1 FROM entries WHERE participant=?)
        AND (?='free' OR (accepted_at IS NOT NULL AND participant=? AND EXISTS(
           SELECT 1 FROM progress WHERE participant=? AND active_ms>=?))) RETURNING receipt`,
      )
      .bind(
        receipt,
        visit.id,
        participant,
        participant,
        route,
        participant,
        participant,
        campaign.targetMs,
      ),
    db
      .prepare(
        `UPDATE visits SET receipt=? WHERE participant=? AND receipt IS NULL
      AND EXISTS (SELECT 1 FROM entries WHERE participant=? AND receipt=?)`,
      )
      .bind(receipt, participant, participant, receipt),
    db
      .prepare(
        `UPDATE devices SET detached=1 WHERE visit IN
      (SELECT id FROM visits WHERE (id=? OR participant=?) AND receipt IS NOT NULL)`,
      )
      .bind(visit.id, participant),
  ]);
  const confirmed = result[2]?.results[0]?.receipt;
  if (!confirmed) {
    const current = await visitById(db, visit.id);
    if (current?.receipt) return current.receipt;
    throw new Refusal(
      409,
      "You need 30 active minutes for this route. You can also use the free entry form.",
    );
  }
  return String(confirmed);
}
