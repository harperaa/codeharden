/** What has to be read is never lower than this, in CSS pixels: about five lines. */
const LEAST = 96;

/**
 * A text that must be readable to its end before something can be said yes to. It is as tall as it
 * needs to be; only where the page is too low does it scroll, and then `more` says so until its
 * end has been on screen.
 */
export class ReadThrough {
  /** Stands right below the text. */
  readonly more = document.createElement("p");
  private hasBeenRead = false;
  private isFitted = false;
  private content: string | null = null;
  private readonly sizes = new ResizeObserver(() => this.look());

  constructor(
    readonly element: HTMLElement,
    /** It has been read to its end, or it hasn't after all. */
    private readonly changed: () => void,
  ) {
    this.more.className = "more";
    this.more.textContent = "There is more below. Read to the end to approve.";
    this.more.id = `${element.id}-more`;
    this.more.hidden = true;
    // Whoever has no mouse has to be able to scroll it as well.
    element.tabIndex = 0;
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", "What you would approve");
    element.addEventListener("scroll", this.look, { passive: true });
    this.sizes.observe(element);
  }

  /** Nothing of this stays behind on the element: it can hold another question's text next. */
  destroy(): void {
    const { element, more, sizes } = this;
    sizes.disconnect();
    element.removeEventListener("scroll", this.look);
    for (const name of ["tabindex", "role", "aria-label"]) element.removeAttribute(name);
    element.style.removeProperty("max-height");
    element.scrollTop = 0;
    more.remove();
  }

  get isRead(): boolean {
    return this.hasBeenRead;
  }

  /** As tall as all of it would be, in CSS pixels. */
  get wanted(): number {
    const { element } = this;
    return element.scrollHeight + element.offsetHeight - element.clientHeight;
  }

  /** Gives it this much room, in CSS pixels, and sees whether that is enough. */
  fit(room: number): void {
    const { style } = this.element;
    const height = `${Math.max(LEAST, Math.floor(room))}px`;
    if (style.maxHeight !== height) style.maxHeight = height;
    this.isFitted = true;
    this.look();
  }

  private look = (): void => {
    const { element, more } = this;
    // Before it has its room it can look whole while the page around it cuts it off.
    if (!this.isFitted || !element.clientHeight) return;
    // Another text has to be read from its beginning.
    if (element.textContent !== this.content) {
      if (this.content !== null) element.scrollTop = 0;
      this.content = element.textContent;
      if (this.hasBeenRead) {
        this.hasBeenRead = false;
        this.changed();
      }
    }
    const isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 3;
    if (more.hidden !== isAtEnd && !this.hasBeenRead) more.hidden = isAtEnd;
    if (!isAtEnd || this.hasBeenRead) return;
    this.hasBeenRead = true;
    more.hidden = true;
    this.changed();
  };
}
