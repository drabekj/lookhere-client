import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_RULES, type SanitizeRules, checkAllow, cloneRules } from "./sanitize-core.js";

export * from "./sanitize-core.js";

const RULES_FILE = "lookhere.sanitize.json";
/** Old name (before the rename to LookHere), read when `lookhere.sanitize.json` is not there. */
const OLD_RULES_FILE = "exhibit.sanitize.json";

/**
 * Defaults merged with `lookhere.sanitize.json` (else the old `exhibit.sanitize.json`) in `cwd`
 * (if present). File entries add to the defaults; `allow.headers` / `allow.keys` remove names from redaction.
 */
export function loadRules(cwd: string): SanitizeRules {
  const name = existsSync(join(cwd, RULES_FILE)) ? RULES_FILE : OLD_RULES_FILE;
  const file = join(cwd, name);
  if (!existsSync(file)) return cloneRules(DEFAULT_RULES);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${name}: invalid JSON (${(err as Error).message})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${name}: expected an object`);
  }
  const extra = raw as Record<string, unknown>;
  const merged = cloneRules(DEFAULT_RULES);
  for (const field of ["headers", "keys", "regexes", "dropHosts"] as const) {
    const value = extra[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
      throw new Error(`${name}: "${field}" must be an array of strings`);
    }
    merged[field] = [...new Set([...merged[field], ...value])];
  }
  if (extra.allow !== undefined) {
    const allow = extra.allow as Record<string, unknown>;
    if (!allow || typeof allow !== "object" || Array.isArray(allow)) {
      throw new Error(`${name}: "allow" must be an object`);
    }
    for (const field of ["headers", "keys"] as const) {
      const value = allow[field];
      if (value === undefined) continue;
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
        throw new Error(`${name}: "allow.${field}" must be an array of strings`);
      }
      merged.allow![field] = [...new Set([...merged.allow![field], ...value])];
    }
    checkAllow(merged.allow!, `${name}: `);
  }
  for (const r of merged.regexes) {
    try {
      new RegExp(r, "i");
    } catch (err) {
      throw new Error(`${name}: "regexes" has an invalid regex ${JSON.stringify(r)} (${(err as Error).message})`);
    }
  }
  return merged;
}

