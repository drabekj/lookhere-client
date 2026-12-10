import { memo } from "react";
import { Search } from "lucide-react";
import { Input } from "@/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

export type FilterOption<V extends string> = { value: V; label: string; title?: string };

type ToolbarProps<V extends string> = {
  label: string;
  options: readonly FilterOption<V>[];
  filter: V;
  onFilter(v: V): void;
  query: string;
  onQuery(q: string): void;
  placeholder: string;
  /** "12 of 340" style count, shown when a filter or search is on. */
  count?: string;
};

function ToolbarImpl<V extends string>({
  label,
  options,
  filter,
  onFilter,
  query,
  onQuery,
  placeholder,
  count,
}: ToolbarProps<V>) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-4 py-1.5">
      <ToggleGroup
        type="single"
        value={filter}
        variant="segmented"
        onValueChange={(v) => v && onFilter(v as V)}
        aria-label={label}
      >
        {options.map((o) => (
          <ToggleGroupItem key={o.value} value={o.value} title={o.title}>
            {o.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="relative min-w-0 flex-1">
        <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
        <Input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="pr-2 pl-8"
        />
      </div>
      {count && <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">{count}</span>}
    </div>
  );
}

export const Toolbar = memo(ToolbarImpl) as typeof ToolbarImpl;
