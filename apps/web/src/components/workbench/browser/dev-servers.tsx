import { useQuery } from "@tanstack/react-query";
import { Server } from "lucide-react";
import { useState } from "react";
import { IconAction } from "@/components/common/icon-action";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useClient } from "@/lib/api";
import type { SessionBrowser } from "./use-session-browser";

/** Ports probed for dev servers besides the runner's own child processes. */
export const PROBE_PORTS = [3000, 3001, 4173, 4321, 5173, 5174, 8000, 8080];

interface Props {
  sessionId: string;
  browser: SessionBrowser;
}

/** The running dev servers, looked for while the menu is open; one opens in a new tab. */
function DevServerItems({ sessionId, browser, open }: Props & { open: boolean }) {
  const client = useClient();
  const servers = useQuery({
    queryKey: ["dev-servers"],
    queryFn: () => client.browser.devServers(PROBE_PORTS),
    enabled: open,
    staleTime: 5_000,
  });
  const launch = (port: number, url: string) => {
    if (browser.open)
      void browser.run("Couldn't open the dev server", () =>
        client.browser.openDevServer(sessionId, port),
      );
    else void browser.openBrowser(url);
  };
  return (
    <>
      <DropdownMenuLabel className="text-2xs">Running dev servers</DropdownMenuLabel>
      {servers.isLoading && (
        <div className="px-2 py-1.5 text-2xs text-muted-foreground">Looking…</div>
      )}
      {servers.data?.servers.length === 0 && (
        <div className="px-2 py-1.5 text-2xs text-muted-foreground">
          None found. Start one in the terminal, then check again.
        </div>
      )}
      {servers.data?.servers.map((s) => (
        <DropdownMenuItem
          key={s.port}
          className="text-xs touch:min-h-10"
          onSelect={() => launch(s.port, s.url)}
        >
          <span className="size-1.5 rounded-full bg-status-done" />
          <span className="font-mono">{s.url.replace(/^https?:\/\//, "")}</span>
          {s.pid !== null && (
            <span className="ml-auto text-3xs text-muted-foreground">pid {s.pid}</span>
          )}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** The dev servers behind a button: a small icon in the address bar, or a labelled button. */
export function DevServerMenu({
  variant = "icon",
  className,
  ...props
}: Props & { variant?: "icon" | "button"; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        {variant === "icon" ? (
          <IconAction type="button" label="Dev servers" className={className}>
            <Server />
          </IconAction>
        ) : (
          <Button type="button" size="sm" variant="outline" className={className}>
            <Server /> Dev servers
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DevServerItems {...props} open={open} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same list as an entry of the browser's own menu, where the toolbar has no room. */
export function DevServerSubmenu(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger className="text-xs touch:min-h-10">
        <Server /> Dev servers
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        <DevServerItems {...props} open={open} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
