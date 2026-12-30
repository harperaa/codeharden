import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import type { WorldSetting } from "../../model/engine";
import { rememberSound, wantsSound } from "../../model/sound-choice";
import type { SoundPort } from "./scene/sound-port";
import type { Ear, HallSound } from "./sound";

const GESTURES = ["pointerdown", "keydown"] as const;

/**
 * Whether the hall can be heard. Off until somebody turns it on in the cog's panel, remembered in
 * this browser, and silent while the tab is hidden. The sounds themselves are only loaded once
 * they are wanted, after a click or a key: before that no browser would let them be heard.
 */
export class SoundSwitch {
  private on = wantsSound();
  private sound: HallSound | null = null;
  private context: AudioContext | null = null;
  private over = false;
  private pausing: ReturnType<typeof setTimeout> | undefined;

  readonly setting: WorldSetting = {
    id: "sound",
    label: "Sound",
    hint: "Hear the hall and everything that happens in it",
    get: () => this.on,
    set: (on) => {
      this.on = on;
      rememberSound(on);
      if (on) void this.start();
      else this.quiet();
    },
  };

  private readonly offHidden: () => void;

  constructor(
    private readonly ear: Ear,
    /** Who plays on it from now on; null while nobody would hear it. */
    private readonly give: (sound: SoundPort | null) => void,
  ) {
    this.offHidden = onPageHidden(this.followTab);
    if (!this.on) return;
    if (navigator.userActivation?.isActive) void this.start();
    else for (const name of GESTURES) window.addEventListener(name, this.gesture, true);
  }

  private gesture = (): void => {
    this.stopWaiting();
    if (this.on) void this.start();
  };
  private stopWaiting(): void {
    for (const name of GESTURES) window.removeEventListener(name, this.gesture, true);
  }

  private async start(): Promise<void> {
    this.stopWaiting();
    clearTimeout(this.pausing);
    try {
      // Made right away, while the click that allows it still counts.
      this.context ??= new AudioContext({ latencyHint: "interactive" });
      const { context } = this;
      const { HallSound } = await import("./sound");
      if (this.over || !this.on) return;
      if (!this.sound) {
        this.sound = new HallSound(context, this.ear);
        this.sound.output.gain.value = 0;
        this.sound.output.connect(context.destination);
        if (import.meta.env.DEV) this.show(this.sound);
      }
      if (pageHidden()) return;
      await context.resume();
      this.sound.output.gain.setTargetAtTime(1, context.currentTime, 0.25);
      this.give(this.sound);
    } catch {
      // No sound device, or too many open elsewhere: the hall stays silent, and works as before.
      this.give(null);
    }
  }

  private quiet(): void {
    this.stopWaiting();
    this.give(null);
    const { context, sound } = this;
    if (!context || !sound) return;
    sound.output.gain.setTargetAtTime(0, context.currentTime, 0.05);
    this.pausing = setTimeout(() => void context.suspend(), 300);
  }

  private followTab = (): void => {
    if (!this.on || !this.context) return;
    if (pageHidden()) {
      this.give(null);
      void this.context.suspend();
    } else void this.start();
  };

  /** In development, for measuring and for recording films. */
  private show({ context, output }: HallSound): void {
    const { __den: den } = window as { __den?: { audio?: unknown } };
    if (den) den.audio = { context, output };
  }

  destroy(): void {
    this.over = true;
    this.stopWaiting();
    clearTimeout(this.pausing);
    this.offHidden();
    this.sound?.dispose();
    this.sound = null;
    // Browsers keep only a few of these open: this one goes for good.
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}
