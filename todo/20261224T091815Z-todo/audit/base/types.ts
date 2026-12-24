import { createHash } from "node:crypto";

const UTC_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

export interface JsonPrimitiveMap {
  readonly [key: string]: unknown;
}

/** Strict Gregorian ISO-8601 basic UTC validator (YYYYMMDDTHHMMSSZ). */
export function validateIsoUtc(ts: string): boolean {
  const m = UTC_RE.exec(ts);
  if (!m) return false;
  const year = Number.parseInt(m[1] ?? "0", 10);
  const month = Number.parseInt(m[2] ?? "0", 10);
  const day = Number.parseInt(m[3] ?? "0", 10);
  const hour = Number.parseInt(m[4] ?? "0", 10);
  const minute = Number.parseInt(m[5] ?? "0", 10);
  const second = Number.parseInt(m[6] ?? "0", 10);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day >= 1 && day <= maxDays;
}

/** Compute SHA-256 hex digest; optionally binds and validates an ISO UTC stamp. */
export function sha256Hex(input: string | Uint8Array, stampUtc?: string): string {
  if (stampUtc !== undefined && !validateIsoUtc(stampUtc)) {
    throw new Error(`Invalid UTC timestamp for digest binding: ${stampUtc}`);
  }
  return createHash("sha256").update(input).digest("hex");
}

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeJsonValue(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const [k, v] of entries) {
      if (v !== undefined) {
        out[k] = normalizeJsonValue(v);
      }
    }
    return out;
  }
  return value;
}

/** Deterministic sorted-key JSON serialization with optional SHA-256 verification. */
export function stableJson(value: unknown, expectedSha256?: string): string {
  const serialized = JSON.stringify(normalizeJsonValue(value), null, 2);
  if (expectedSha256 !== undefined) {
    const actual = sha256Hex(serialized);
    if (actual !== expectedSha256) {
      throw new Error(`stableJson digest mismatch: expected ${expectedSha256}, got ${actual}`);
    }
  }
  return serialized;
}

export function currentUtcStamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}
