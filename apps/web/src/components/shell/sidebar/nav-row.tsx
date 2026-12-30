import { Link, type LinkProps, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const rowBase =
  "group/row relative flex min-h-[var(--nav-row)] pointer-coarse:min-h-11 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1 text-[13px] text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring";
export const rowActive =
  "bg-sidebar-accent font-medium text-sidebar-accent-foreground hover:bg-sidebar-accent [&>svg:first-child]:text-primary";

/** A project's sessions, set in under its name. */
export const childGroup = "flex flex-col gap-px pl-[1.375rem]";

/** True when `href` is the current path. */
export function useIsActive(href: string, exact = true): boolean {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return exact ? pathname === href : pathname.startsWith(href);
}

/** A sidebar row that links somewhere. The page on screen is filled in, its icon in amber. */
export function NavRow({
  href,
  link,
  children,
  className,
  exact = true,
  title,
}: {
  href: string;
  link: LinkProps;
  children: ReactNode;
  className?: string;
  exact?: boolean;
  title?: string;
}) {
  const active = useIsActive(href, exact);
  return (
    <Link
      {...link}
      title={title}
      activeOptions={{ exact: true }}
      aria-current={active ? "page" : undefined}
      className={cn(rowBase, active && rowActive, className)}
    >
      {children}
    </Link>
  );
}
