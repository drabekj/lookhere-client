import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { envVar, lookhereHome } from "@lookhere/format";
import { IdentityScrubber, identityTerms } from "./identity-core.js";

export * from "./identity-core.js";

/** `<home>/config.json`: `hide` (extra values to hide) and `hideIdentity` (false = off). */
export type LookHereConfig = { hide?: string[]; hideIdentity?: boolean; [k: string]: unknown };

export type IdentityValue = { value: string; source: string };

export function configFile(home: string = lookhereHome()): string {
  return join(home, "config.json");
}

export function readConfig(home: string = lookhereHome()): LookHereConfig {
  const file = configFile(home);
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${file}: invalid JSON (${(err as Error).message})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${file}: expected an object`);
  const c = raw as LookHereConfig;
  if (c.hide !== undefined && (!Array.isArray(c.hide) || !c.hide.every((v) => typeof v === "string"))) {
    throw new Error(`${file}: "hide" must be an array of strings`);
  }
  if (c.hideIdentity !== undefined && typeof c.hideIdentity !== "boolean") {
    throw new Error(`${file}: "hideIdentity" must be true or false`);
  }
  return c;
}

export function writeConfig(config: LookHereConfig, home: string = lookhereHome()): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(configFile(home), `${JSON.stringify(config, null, 2)}\n`);
}

/** False when `hideIdentity: false` is in the config or `$LOOKHERE_HIDE_IDENTITY` is `0` / `false` / `off`. */
export function identityHidingOn(home: string = lookhereHome(), env: NodeJS.ProcessEnv = process.env): boolean {
  const e = envVar("HIDE_IDENTITY", env)?.toLowerCase();
  if (e !== undefined) return !["0", "false", "off", "no"].includes(e);
  return readConfig(home).hideIdentity !== false;
}

const run = (file: string, args: string[]): string => {
  try {
    return execFileSync(file, args, { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

/** The OS user's full name: macOS `id -F`, Linux GECOS (`getent passwd`). Empty when not known. */
function osFullName(user: string): string {
  if (process.platform === "darwin") return run("id", ["-F"]);
  if (process.platform === "linux") return (run("getent", ["passwd", user]).split(":")[4] ?? "").split(",")[0]!.trim();
  return "";
}

/**
 * The identity values to hide, with where each comes from: global git `user.name` and
 * `user.email`, the OS user name and full name, the cloud login email (`cloud.json`), and the
 * `hide` list in `config.json`. Each source fails silently. `$LOOKHERE_IDENTITY_AUTO=0`: only the
 * `hide` list (tests, shared CI machines).
 */
export function collectIdentity(home: string = lookhereHome(), env: NodeJS.ProcessEnv = process.env): IdentityValue[] {
  const out: IdentityValue[] = [];
  const add = (value: string | undefined, source: string) => {
    const v = value?.trim();
    if (v && !out.some((o) => o.value.toLowerCase() === v.toLowerCase())) out.push({ value: v, source });
  };
  if (envVar("IDENTITY_AUTO", env) === "0") {
    for (const v of readConfig(home).hide ?? []) add(v, "config hide");
    return out;
  }
  add(run("git", ["config", "--global", "user.name"]), "git user.name");
  add(run("git", ["config", "--global", "user.email"]), "git user.email");
  let user = "";
  try {
    user = userInfo().username;
  } catch {
    // no user (some containers)
  }
  add(user, "OS user");
  if (user) add(osFullName(user), "OS full name");
  try {
    const cloud = JSON.parse(readFileSync(join(home, "cloud.json"), "utf8")) as { email?: unknown };
    if (typeof cloud.email === "string") add(cloud.email, "lookhere login");
  } catch {
    // not logged in
  }
  for (const v of readConfig(home).hide ?? []) add(v, "config hide");
  return out;
}

/**
 * The scrubber for a run: `false` = off (empty), a list = exactly these values, undefined =
 * collected (`collectIdentity`) unless the config or env turns hiding off.
 */
export function identityScrubber(values?: false | readonly string[], home: string = lookhereHome()): IdentityScrubber {
  if (values === false) return new IdentityScrubber([]);
  if (values) return new IdentityScrubber(identityTerms(values));
  if (!identityHidingOn(home)) return new IdentityScrubber([]);
  return new IdentityScrubber(identityTerms(collectIdentity(home).map((v) => v.value)));
}
