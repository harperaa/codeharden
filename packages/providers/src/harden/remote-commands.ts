import { hostname } from "node:os";

/**
 * Where the words of an `ssh` command stop being this computer's (§11.2). This module is
 * CodeHarden's: `../policy/run-folder` looks for programs with a folder option (`tar -C`,
 * `git -C`) in all of a command's words, and asks here which of them are for another computer:
 * the ones after ssh's destination and options (`ssh host tar -x -C /srv/app`).
 *
 * Only that reading changes. ssh's own options, redirects, pipes and what the shell runs first
 * (`"$(…)"`) are judged as for any command, and so is every word when the destination is this
 * computer, isn't written out, or may be another one than it says (`SETTINGS`, `-F`).
 */

/** ssh by its own name or its usual path: another file called `ssh` may run its words here. */
const SSH = /^(?:\/usr\/bin\/)?ssh(?:\.exe)?$/;

/** ssh's options that take a value, attached or as the next word. */
const VALUED = new Set("BbcDEeFIiJLlmOopPQRSWw");

/** A setting written out (`-o Name=value`, `-o "Name value"`), with its name. */
const SETTING = /^\s*([a-z\d]+)\s*[=\s]/i;
/** The settings that decide which computer ssh reaches, besides its destination. */
const SETTINGS = new Set(["hostname", "proxycommand"]);

/** `[ssh://][user@]host[:port]`, all of it written out; an IPv6 address with or without `[]`. */
const DESTINATION =
  /^(?:ssh:\/\/)?(?:[\w.+-]+@)?(?:\[([\da-f:.]+)\]|([\da-z][\w.-]*)|([\da-f]*:[\da-f:.]*))(?::\d+)?\/?$/i;

/** This computer's addresses, as `URL` writes them (`127.1` is `127.0.0.1`). */
const LOOPBACK = /^(?:127\.[\d.]+|0\.0\.0\.0|\[::1?\]|\[::ffff:(?:7f[\da-f]{2}:[\da-f]+|0:0)\])$/;

/** True when `host` is this computer, or can't be read. */
function isThisComputer(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (/(?:^|\.)(?:localhost|localdomain)$/.test(name)) return true;
  const own = hostname().toLowerCase();
  const short = (value: string) => value.split(".")[0];
  if (name === own || name === short(own) || name === `${short(own)}.local`) return true;
  // Names may hold `_`, which addresses don't.
  if (!/^[\da-fx:.]+$/.test(name)) return false;
  try {
    return LOOPBACK.test(new URL(`http://${name.includes(":") ? `[${name}]` : name}/`).hostname);
  } catch {
    return true;
  }
}

/** True when ssh's option `letter` with `value` may send it elsewhere than its destination. */
function redirects(letter: string, value: string): boolean {
  if (letter === "F") return true;
  if (letter !== "o") return false;
  const name = SETTING.exec(value)?.[1]?.toLowerCase();
  return name === undefined || SETTINGS.has(name);
}

/**
 * How many of `tokens` (a command's words, from its program on) are for this computer: all of
 * them, unless it is ssh with a command for another one.
 */
export function localWords(tokens: readonly string[]): number {
  const all = tokens.length;
  if (!SSH.test(tokens[0] ?? "")) return all;
  let destination: string | undefined;
  let i = 1;
  // ssh reads options before its destination and again after it.
  for (; i < all; i += 1) {
    const word = tokens[i] as string;
    if (word === "--") {
      // Before the destination, options may still follow it (it depends on ssh's version).
      if (destination === undefined) continue;
      i += 1;
      break;
    }
    if (!/^-./.test(word)) {
      if (destination !== undefined) break;
      destination = word;
      continue;
    }
    for (let k = 1; k < word.length; k += 1) {
      const letter = word[k] as string;
      if (!VALUED.has(letter)) continue;
      const value = word.slice(k + 1) || tokens[++i];
      if (value === undefined || redirects(letter, value)) return all;
      break;
    }
  }
  const host = DESTINATION.exec(destination ?? "");
  if (!host || isThisComputer((host[1] ?? host[2] ?? host[3]) as string)) return all;
  return Math.min(i, all);
}
