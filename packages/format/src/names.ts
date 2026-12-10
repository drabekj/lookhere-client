// File names for recordings. Browser-safe (used by the player and the CLI).
import type { Recording } from "./schema.js";

/** File-name-safe form of a title: "Save fails: 500!" -> "save-fails-500". */
export function slug(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
}

/** Base name for files of a recording: `slug(title)`, or the id when the slug is empty. */
export function baseName(ex: Recording): string {
  return slug(ex.manifest.title) || ex.manifest.id;
}

/** Default name of the HTML export: `<baseName>.lookhere.html`. */
export function exportFileName(ex: Recording): string {
  return `${baseName(ex)}.lookhere.html`;
}
