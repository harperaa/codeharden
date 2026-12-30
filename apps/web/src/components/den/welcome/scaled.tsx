import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** What a picture is laid out as before it is shown smaller. */
export interface PictureSize {
  width: number;
  height: number;
}

/**
 * A small picture of something large: `children` are laid out at `size` and scaled to fill the
 * box. A picture is only to look at, so nothing in it takes the pointer, the keyboard or a
 * screen reader's time.
 */
export function Scaled({
  size: { width, height },
  className,
  children,
}: {
  size: PictureSize;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const outer = box.current;
    const inner = page.current;
    if (!outer || !inner) return;
    const fit = () => {
      const scale = Math.max(outer.clientWidth / width, outer.clientHeight / height);
      inner.style.transform = `scale(${scale})`;
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(outer);
    return () => sizes.disconnect();
  }, [width, height]);
  return (
    <div
      ref={box}
      className={cn("relative overflow-hidden text-left", className)}
      aria-hidden
      inert
    >
      <div
        ref={page}
        className="absolute bottom-0 left-0 origin-bottom-left"
        style={{ width, height }}
      >
        {children}
      </div>
    </div>
  );
}
