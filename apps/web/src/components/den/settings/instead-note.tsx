import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Instead } from "../use-world";

/** Why this isn't the chosen world, and the way back to it. */
export function InsteadNote({ instead: { why, back, goBack } }: { instead: Instead }) {
  const [notYet, setNotYet] = useState(false);
  return (
    <div className="space-y-3 rounded-lg bg-muted/60 px-3 py-3 text-sm" data-testid="den-instead">
      <p>{why}</p>
      {back && (
        <>
          <Button variant="outline" className="h-10" onClick={() => setNotYet(!goBack())}>
            {back}
          </Button>
          <div role="status" className="space-y-3">
            {notYet && (
              <>
                <p>
                  The browser still has them switched off. Reloading the page brings them back now.
                </p>
                <Button variant="outline" className="h-10" onClick={() => window.location.reload()}>
                  <RefreshCw /> Reload
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
