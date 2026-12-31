import type { UserInput } from "@codeden/contracts";

/**
 * A queued message with its text replaced in the tray. The edit may come from another device, so
 * a message of the user's no longer counts as written on this computer; one that wasn't theirs
 * stays that way.
 */
export function hardenEdited(input: UserInput, text: string): UserInput {
  const { sentAt: _sentAt, ...rest } = input;
  const edited = { ...rest, text };
  return input.fromThisComputer === undefined ? edited : { ...edited, fromThisComputer: false };
}
