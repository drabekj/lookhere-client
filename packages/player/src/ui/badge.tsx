import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/** Chips per the guide: 4px radius, muted fill, 12px text. Count chips add `font-mono`. */
const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-xs border border-transparent px-1.5 py-0.5 text-xs leading-4 font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-ring transition-[color,background-color,box-shadow] duration-150 overflow-hidden",
  {
    variants: {
      variant: {
        default: "bg-muted text-ink-2 [a&]:hover:bg-line/60 [a&]:hover:text-foreground",
        secondary: "bg-muted text-ink-2 [a&]:hover:bg-line/60 [a&]:hover:text-foreground",
        destructive: "bg-destructive/10 text-destructive [a&]:hover:bg-destructive/15",
        outline: "border-line text-ink-2 [a&]:hover:bg-muted [a&]:hover:text-foreground",
        accent: "bg-lookhere-soft text-lookhere",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";
  return <Comp data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
