import type { AutonomyLevel } from "@codeden/contracts";
import { type ReactNode, useState } from "react";
import { useUnrestrictedHere } from "@/components/harden/unrestricted-here";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** Why Unrestricted needs a confirmation (§11.2), shown before it is chosen. */
export const UNRESTRICTED_WARNING =
  "The agent, and every subagent it runs, stops asking for approval, also outside its worktree: it can change anything on this machine your account can. CodeDen's own home and the files that hold a sign-in stay refused, and only a few things still ask, such as the agents' own allow-lists, a change to your whole home folder and deleting a GitHub repository. Sessions the factory, a PM or an automation starts stay at Full. Use it only on a machine or sandbox you can afford to lose.";

/**
 * Guard a permission picker's `onChange`: choosing Unrestricted from another level opens one
 * confirmation, and only confirming applies it. Every other level applies at once. Render
 * `dialog` next to the picker. `blocked` says why the level can't be chosen here (another device,
 * `useUnrestrictedHere`): show it, with the level disabled.
 */
export function useUnrestrictedConfirm(
  current: AutonomyLevel | null | undefined,
  onChange: (level: AutonomyLevel) => void,
): { choose: (level: AutonomyLevel) => void; dialog: ReactNode; blocked: string | null } {
  const [asking, setAsking] = useState(false);
  const elsewhere = useUnrestrictedHere();
  const blocked = current === "unrestricted" ? null : elsewhere;
  const choose = (level: AutonomyLevel) => {
    if (level === "unrestricted" && current !== "unrestricted") {
      if (!blocked) setAsking(true);
    } else onChange(level);
  };
  const dialog = (
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent data-testid="unrestricted-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>Switch to Unrestricted?</AlertDialogTitle>
          <AlertDialogDescription>{UNRESTRICTED_WARNING}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => onChange("unrestricted")}>
            Use Unrestricted
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { choose, dialog, blocked };
}
