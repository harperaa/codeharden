import { isListening, portIsFree } from "@codeden/providers";

/** Whether a loopback port answers or is free: the dev preview's shared engine. */
export { isListening, portIsFree };

export interface PortRange {
  from: number;
  to: number;
}

/**
 * Hands out loopback ports from a range. `next` moves on from the last port given, so a port
 * a stopped preview just released isn't the first one handed to the next preview while its
 * old process may still be letting go of it.
 */
export class PortAllocator {
  private cursor = 0;

  constructor(private readonly isFree: (port: number) => Promise<boolean> = portIsFree) {}

  /** `count` free ports from the range, none of them in `taken`; null when it has too few. */
  async next(
    count: number,
    range: PortRange,
    taken: ReadonlySet<number>,
  ): Promise<number[] | null> {
    const from = Math.min(range.from, range.to);
    const size = Math.abs(range.to - range.from) + 1;
    const found: number[] = [];
    for (let i = 0; i < size && found.length < count; i++) {
      const port = from + ((this.cursor + i) % size);
      if (taken.has(port) || found.includes(port)) continue;
      if (await this.isFree(port)) found.push(port);
    }
    if (found.length < count) return null;
    const last = found[found.length - 1] as number;
    this.cursor = (last - from + 1) % size;
    return found;
  }
}
