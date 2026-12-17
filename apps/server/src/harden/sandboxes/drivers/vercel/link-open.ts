import type { LinkBook } from "./link-book";
import { httpStatusOf, type VercelCommand, type VercelSandbox } from "./port";

/**
 * Opening a Vercel sandbox's link (`docs/codeharden-cloud-sandboxes.md` §4; review of C7, M8):
 * one open at a time per sandbox, so two never read the same previous link, and a new link opens
 * only once the previous one is confirmed gone (killed and exited, or unknown to the API);
 * otherwise the attempt fails and the runner client tries again. Split from the driver.
 */
export class LinkOpener {
  private readonly opening = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: {
      links: LinkBook;
      running: (name: string) => Promise<VercelSandbox>;
      within: <T>(work: Promise<T>, what: string) => Promise<T>;
    },
  ) {}

  open(name: string, command: string | undefined, args: string[]): Promise<VercelCommand> {
    const before = this.opening.get(name) ?? Promise.resolve();
    const fn = () => this.openNow(name, command, args);
    const run = before.then(fn, fn);
    this.opening.set(
      name,
      run.catch(() => undefined),
    );
    return run;
  }

  private async openNow(name: string, command: string | undefined, args: string[]) {
    if (!command) throw new Error("No link command");
    const { links, running, within } = this.deps;
    const box = await running(name);
    const previous = links.link(name);
    if (previous) {
      await within(endLink(box, previous), `Ending ${name}'s last link`);
      links.setLink(name, null);
    }
    const link = await within(
      box.runCommand({ cmd: command, args, stdin: true }),
      `Linking to ${name}`,
    );
    links.setLink(name, link.cmdId);
    return link;
  }
}

/**
 * Kill a link command and wait until it has exited. One the API no longer knows is gone, and so
 * is one that already exited (a `runner-link` that found no runner yet, the usual first attempt
 * while the runner is still starting): it is never killed, since the API may refuse to kill a
 * finished command, which would refuse every later link to the sandbox. A kill that fails is
 * asked about once more: refused only while the old link may still run.
 */
async function endLink(box: VercelSandbox, cmdId: string): Promise<void> {
  const read = async (): Promise<VercelCommand | null> => {
    try {
      return await box.getCommand(cmdId);
    } catch (error) {
      if (httpStatusOf(error) === 404) return null;
      throw error;
    }
  };
  const old = await read();
  if (!old || old.exitCode !== null) return;
  try {
    await old.kill("SIGKILL");
  } catch (error) {
    const again = await read();
    if (!again || again.exitCode !== null) return;
    throw error;
  }
  await old.wait(AbortSignal.timeout(15_000));
}
