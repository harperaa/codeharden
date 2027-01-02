// The release code: the second factor of a real run of the "Release CodeHarden" workflow
// (.github/workflows/harden-release.yml; docs/codeharden-desktop-release.md, "The release
// code"). The owner approves the run's `release` environment on GitHub and types the current
// six-digit code of their authenticator app into the approval's comment. Each signing job runs
// this first, before anything is checked out, and stops unless:
//   - this run has an approval of the environment `release` by the repository's owner
//     (GitHub's "Get the review history for a workflow run"), and
//   - that approval's comment, trimmed, is six digits and is the time-based code (RFC 6238:
//     HMAC-SHA1, 30-second steps, 6 digits) of the key RELEASE_TOTP_SECRET for now, up to
//     BEHIND_STEPS steps ago or AHEAD_STEPS steps ahead.
// GitHub's review history gives no time for a review, so the code is checked against the time
// the job runs: a runner that takes a while to start must not fail a code typed correctly,
// hence the steps behind; a phone's clock a little fast, hence the one step ahead.
//
// Read from the environment, never from arguments (the workflow step sets them):
//   RELEASE_TOTP_SECRET  the key, base32 (spaces, lower case and `=` padding are accepted)
//   APPROVALS            the review history, as GitHub's JSON array
//   OWNER                the repository's owner (`github.repository_owner`)
//   RELEASE_APPROVAL     the repository variable: unset or `required`, or `none`
// Prints only pass or fail and the approver's login: never the key, a code or a comment.
// Plain Node, no dependencies.
import { createHmac, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

export const STEP_SECONDS = 30;
export const DIGITS = 6;
/** Codes of up to 4 steps ago count: a code shown at the very end of its step still passes 2 minutes later. */
export const BEHIND_STEPS = 4;
/** And of the next step, for a phone whose clock is a little ahead. */
export const AHEAD_STEPS = 1;
/** RFC 4226 asks for a shared secret of at least 128 bits. */
export const MIN_KEY_BYTES = 16;
export const ENVIRONMENT = "release";
export const DOCS = 'docs/codeharden-desktop-release.md, "The release code"';

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * The bytes of a base32 key (RFC 4648), as authenticator apps take it: case and spaces don't
 * matter, `=` padding is optional. Throws on any other character or an empty key.
 */
export function base32Decode(text) {
  const clean = String(text).replace(/\s+/g, "").toUpperCase().replace(/=+$/, "");
  if (clean === "") throw new Error("empty key");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error("not base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/** The HOTP value (RFC 4226) of `key` for `counter`, as a string of `digits` digits. */
export function hotp(key, counter, digits = DIGITS) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The TOTP value (RFC 6238, SHA-1) of `key` at `seconds` since the Unix epoch. */
export function totp(key, seconds, digits = DIGITS) {
  return hotp(key, Math.floor(seconds / STEP_SECONDS), digits);
}

/** Whether `code` is exactly six ASCII digits, after trimming. */
export function isCodeShaped(code) {
  return typeof code === "string" && /^[0-9]{6}$/.test(code.trim());
}

/** Whether `code` is the key's code at `seconds`, or within the allowed steps around it. */
export function codeMatches(key, code, seconds) {
  if (!isCodeShaped(code)) return false;
  const given = Buffer.from(code.trim());
  const step = Math.floor(seconds / STEP_SECONDS);
  let found = false;
  for (let s = step - BEHIND_STEPS; s <= step + AHEAD_STEPS; s++) {
    if (s < 0) continue;
    // Every candidate is compared, in constant time, whatever an earlier one said.
    if (timingSafeEqual(Buffer.from(hotp(key, s)), given)) found = true;
  }
  return found;
}

const sameLogin = (a, b) =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

const namesRelease = (review) =>
  Array.isArray(review?.environments) &&
  review.environments.some((environment) => environment?.name === ENVIRONMENT);

const fail = (message) => ({ ok: false, message });

/**
 * The verdict on one signing job's approval.
 * @param {{ approvals: unknown, owner: string, secret: string | undefined, approval?: string, seconds: number }} input
 * @returns {{ ok: boolean, message: string, approver?: string }}
 */
export function checkReleaseCode({ approvals, owner, secret, approval = "", seconds }) {
  const mode = approval === "" ? "required" : approval;
  if (mode !== "required" && mode !== "none") {
    return fail(
      "The repository variable RELEASE_APPROVAL must be unset (required), required or none.",
    );
  }
  if (!Array.isArray(approvals)) {
    return fail(
      "This run's approvals could not be read, so the release code can't be checked. Nothing was signed or published.",
    );
  }
  if (typeof owner !== "string" || owner === "") {
    return fail(
      "The repository's owner is not known, so the approval can't be checked. Nothing was signed or published.",
    );
  }
  const reviews = approvals.filter(namesRelease);
  // A repository that publishes without an approval (RELEASE_APPROVAL=none, no reviewers) has
  // no comment to read. An approval that does exist always needs the code.
  if (mode === "none" && reviews.length === 0) {
    return {
      ok: true,
      message:
        "RELEASE_APPROVAL is none and nobody approved this run: there is no release code to check.",
    };
  }
  if (typeof secret !== "string" || secret.trim() === "") {
    return fail(
      `The environment "${ENVIRONMENT}" has no secret RELEASE_TOTP_SECRET (or it is empty), so the release code can't be checked and a real run stops here. Set it up first (${DOCS}).`,
    );
  }
  let key;
  try {
    key = base32Decode(secret);
  } catch {
    key = null;
  }
  if (!key || key.length < MIN_KEY_BYTES) {
    return fail(
      `The secret RELEASE_TOTP_SECRET is not a usable key: it must be base32, at least ${MIN_KEY_BYTES * 8} bits. Make a new one (${DOCS}).`,
    );
  }
  const approved = reviews.filter((review) => review.state === "approved");
  if (approved.length === 0) {
    return fail(
      `This run has no approval of the environment "${ENVIRONMENT}". Nothing was signed or published: run the workflow again and approve it with the current code.`,
    );
  }
  const byOwner = approved.filter((review) => sameLogin(review.user?.login, owner));
  if (byOwner.length === 0) {
    const who = [...new Set(approved.map((review) => String(review.user?.login ?? "unknown")))];
    return fail(
      `This run was approved by ${who.join(", ")}, not by the repository's owner ${owner}: only the owner's approval with the release code lets a real run sign and publish. Nothing was signed or published.`,
    );
  }
  const good = byOwner.find((review) => codeMatches(key, review.comment ?? "", seconds));
  if (!good) {
    return fail(
      `The approval comment is not a valid code: run the workflow again and type the current code when approving (${DOCS}). Nothing was signed or published.`,
    );
  }
  return {
    ok: true,
    approver: good.user.login,
    message: `The release code in ${good.user.login}'s approval is valid.`,
  };
}

/** Reads the environment, checks, and returns the exit code; `print` gets each log line. */
export function main(env, nowMs, print = console.log) {
  let approvals;
  try {
    approvals = JSON.parse(env.APPROVALS ?? "");
  } catch {
    approvals = undefined;
  }
  const result = checkReleaseCode({
    approvals,
    owner: env.OWNER ?? "",
    secret: env.RELEASE_TOTP_SECRET,
    approval: env.RELEASE_APPROVAL ?? "",
    seconds: Math.floor(nowMs / 1000),
  });
  print(result.ok ? result.message : `::error::${result.message}`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.env, Date.now());
}
