import type { Recording } from "@lookhere/format";
import { findIdentity, identityHidingOn, identityScrubber, type IdentityHit } from "@lookhere/recorder";
import { CliError, EXIT } from "./errors.js";

/** Hits listed in the warning; the rest are counted. */
const SHOW = 5;

export type IdentityCheck = { hits: IdentityHit[]; hidden: number };

/**
 * Finds the person's name and email left in the text data of a recording (comments and
 * narration added later, a recording made with `--no-hide-identity`, an older recording).
 * Nothing when hiding is off in the config. `hidden` = hits the recorder already replaced.
 */
export function checkIdentity(recording: Recording, captions: string | undefined, home: string): IdentityCheck {
  const hidden = recording.manifest.sanitizer.identity ?? 0;
  if (!identityHidingOn(home)) return { hits: [], hidden };
  const s = identityScrubber(undefined, home);
  return { hits: findIdentity({ ...recording, ...(captions !== undefined && { captions }) }, s), hidden };
}

/**
 * Before `export` / `upload`: stops (exit 1) when the text data still has the person's name or
 * email, unless `allow`. Also warns that the video is not changed when the recorder hid hits
 * (the name was on the page, so the video can show it). Lines go to stderr.
 */
export function guardIdentity(recording: Recording, captions: string | undefined, o: { home: string; allow?: boolean; verb: string }): void {
  const { hits, hidden } = checkIdentity(recording, captions, o.home);
  const warn = (line: string) => process.stderr.write(`${line}\n`);
  if (hidden > 0) {
    warn(
      `Note: LookHere replaced your name or email ${hidden} time(s) in the text data. The video is not changed and can show them. ` +
        "Check the video; hide a part with lookhere annotate --shape blur.",
    );
  }
  if (hits.length === 0) return;
  warn(`Your name or email is still in the text data of this recording (${hits.length} hit(s)):`);
  for (const h of hits.slice(0, SHOW)) warn(`  "${h.match}" in ${h.where}: ${h.context}`);
  if (hits.length > SHOW) warn(`  ... and ${hits.length - SHOW} more.`);
  if (o.allow) {
    warn("Going on (--allow-identity).");
    return;
  }
  throw new CliError(
    EXIT.usage,
    `Not ${o.verb}: your name or email is in the recording (see above). Remove it, or run again with --allow-identity.`,
  );
}
