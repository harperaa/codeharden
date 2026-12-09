/**
 * Whose verification record a file is: the one rule (`docs/codeharden-verification-design.md`
 * §6). Opening the record at startup (`record-file.ts`) and carrying lessons over from a set-aside
 * file after **Start a new record** (`lesson-import.ts`) both decide through `ownsRecord` and
 * nothing else. Pure: it reads nothing and changes nothing.
 */

/**
 * What this home's marker says: none there; written before ids existed (`legacy`, valid but
 * naming no id); `unreadable` (there, but not a marker this build can read); or the id it names.
 */
export type MarkerState =
  | { kind: "absent" }
  | { kind: "legacy" }
  | { kind: "unreadable" }
  | { kind: "named"; id: string };

/**
 * The id a file keeps in its `meta` (`record_id`): none (a file from before ids existed), the id,
 * or `unreadable` (the file can't be read as a verification record of this build at all).
 */
export type FileIdentity = { kind: "none" } | { kind: "id"; id: string } | { kind: "unreadable" };

/** Where the file is: at the home's own record path, or set aside by Start a new record. */
export type RecordLocation = "home" | "set-aside";

/**
 * - `own`: this home's record; used, and its lessons may be carried over.
 * - `legacy`: a file from before ids, at the home's own path, with no marker naming another
 *   record. It is adopted: a new id is stamped into both the file and the marker, and from then on
 *   it is `own`.
 * - `finish`: a file with no id at the home's own path beside a marker that names an id. Adoption
 *   writes the marker first and commits the file's id after, so this is an adoption that stopped
 *   between the two: it is finished by stamping the marker's id into the file, and the marker is
 *   left as it is.
 * - `foreign`: never adopted, never imported from, never changed.
 */
export type Ownership = "own" | "legacy" | "finish" | "foreign";

/**
 * The rule. The marker names the record id this home made, and a file is the home's own only when
 * its id is that id. A file with no id is taken only at the home's own record path: beside a
 * marker that names none (legacy or absent) it is adopted with a new id, and beside a marker that
 * names one it finishes an interrupted adoption with that id. Everything else is foreign: an id
 * the marker doesn't name, an id-bearing file with no marker, a file with no id anywhere but the
 * home's own path, an unreadable marker, an unreadable file.
 */
export function ownsRecord(
  marker: MarkerState,
  file: FileIdentity,
  location: RecordLocation,
): Ownership {
  if (marker.kind === "unreadable" || file.kind === "unreadable") return "foreign";
  if (file.kind === "none") {
    if (location !== "home") return "foreign";
    return marker.kind === "named" ? "finish" : "legacy";
  }
  return marker.kind === "named" && file.id === marker.id ? "own" : "foreign";
}

/** Why a file the rule calls foreign isn't this home's record, in words safe to show. */
export function foreignReason(marker: MarkerState, file: FileIdentity): string {
  if (file.kind === "unreadable") return "can't be read as a verification record";
  if (marker.kind === "unreadable") {
    return "can't be confirmed as this home's verification record, because this home's marker can't be read";
  }
  if (marker.kind === "named") {
    return "isn't this home's verification record (another record's id, or none)";
  }
  if (file.kind === "id") {
    return "has a record id this home's marker doesn't name, so it isn't this home's verification record";
  }
  return "has no record id and isn't at this home's record path, so it isn't confirmed as this home's verification record";
}
