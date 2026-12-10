/** Single-quotes `s` for a POSIX shell. Always quotes, so no character is read by the shell. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
