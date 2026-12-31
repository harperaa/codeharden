import { Search } from "lucide-react";
import { useRef } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { formatCombo, shortcut } from "@/lib/shortcuts";
import { useFindInSessionStore } from "@/stores/find-in-session";

/**
 * "Find in session" for a thread's menu: `item` goes in the menu and `onCloseAutoFocus` on its
 * content. The bar opens once the menu has closed, as a closing menu takes the keyboard back to
 * its button.
 */
export function useFindMenuItem(sessionId: string) {
  const chosen = useRef(false);
  return {
    item: (
      <DropdownMenuItem
        onSelect={() => {
          chosen.current = true;
        }}
      >
        <Search />
        Find in session
        <span className="ml-auto text-xs text-muted-foreground">
          {formatCombo(shortcut("find").combo)}
        </span>
      </DropdownMenuItem>
    ),
    onCloseAutoFocus: (event: Event) => {
      if (!chosen.current) return;
      chosen.current = false;
      event.preventDefault();
      useFindInSessionStore.getState().open(sessionId);
    },
  };
}
