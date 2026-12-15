import { memo, type ReactNode } from "react";
import { ShieldCheck, TriangleAlert } from "lucide-react";
import { counts, type Recording, type Manifest } from "@lookhere/format/browser";
import { formatDuration, jiraKey } from "../player/time";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Redacted: 3 headers, 1 param, 2 body keys, 1 input". */
export function redactionText(s: Manifest["sanitizer"]): string {
  return `Redacted: ${[
    plural(s.headers, "header", "headers"),
    plural(s.params, "param", "params"),
    plural(s.bodyKeys, "body key", "body keys"),
    plural(s.inputs, "input", "inputs"),
    ...(s.identity ? [plural(s.identity, "name or email", "names or emails")] : []),
  ].join(", ")}`;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="px-5 py-4 not-first:border-t">
      <h3 className="mb-2.5 text-xs font-[550]">{title}</h3>
      {children}
    </section>
  );
}

function Pairs({ rows }: { rows: [string, ReactNode, boolean?][] }) {
  return (
    <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
      {rows.map(([k, v, mono]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className={mono ? "text-ink-2 min-w-0 font-mono text-[12px] tabular-nums break-all" : "text-ink-2 min-w-0 break-words"}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const InfoPanel = memo(function InfoPanel({ recording }: { recording: Recording }) {
  const m = recording.manifest;
  const c = counts(recording);
  const created = new Date(m.createdAt);
  const total = m.sanitizer.headers + m.sanitizer.params + m.sanitizer.bodyKeys + m.sanitizer.inputs + (m.sanitizer.identity ?? 0);
  return (
    <div className="lookhere-scroll min-h-0 flex-1 overflow-auto pb-4">
      <Group title="Privacy">
        <p className="text-foreground flex items-center gap-2 text-[13px]">
          <ShieldCheck className="text-success size-4 shrink-0" aria-hidden="true" />
          <span>{redactionText(m.sanitizer)}</span>
        </p>
        <p className="text-muted-foreground mt-1.5 text-xs leading-5">
          {total > 0
            ? "Secret values were replaced with [redacted], and your name and email with [name] and [email], before the recording was saved."
            : "No secret values were found. Values that look like secrets are replaced with [redacted]."}
        </p>
      </Group>
      <Group title="Recording">
        {m.incomplete && (
          <p className="text-destructive mb-2.5 flex items-center gap-1.5 text-xs">
            <TriangleAlert className="size-3.5" aria-hidden="true" />
            The recording stopped early. It has the data up to the stop.
          </p>
        )}
        <Pairs
          rows={[
            ["Title", m.title],
            ["Author", `${m.author.name} (${m.author.kind})`],
            ["Recorded", Number.isNaN(created.getTime()) ? m.createdAt : created.toLocaleString()],
            ["Duration", formatDuration(m.durationMs), true],
            ["Jira", m.links.jira.length ? m.links.jira.map(jiraKey).join(", ") : "None"],
            ["Recording id", m.id, true],
            ["Format", m.version, true],
          ]}
        />
      </Group>
      <Group title="Environment">
        <Pairs
          rows={[
            ["Page", m.env.url, true],
            ["Browser", m.env.browser],
            ["OS", m.env.os],
            // 1.6.0: only when the recorder captured them.
            ...(m.env.locale ? [["Locale", m.env.locale] as [string, ReactNode]] : []),
            ...(m.env.timezone ? [["Time zone", m.env.timezone] as [string, ReactNode]] : []),
            ["Viewport", `${m.env.viewport.width} x ${m.env.viewport.height}`, true],
          ]}
        />
      </Group>
      <Group title="Events">
        <Pairs
          rows={[
            ["Actions", c.actions, true],
            ["Navigations", c.navigations, true],
            ["Console", c.console, true],
            ["Network", c.network, true],
            ["Errors", <span className={c.errors ? "text-destructive font-medium" : undefined}>{c.errors}</span>, true],
            ["Steps", c.marks, true],
          ]}
        />
      </Group>
    </div>
  );
});
