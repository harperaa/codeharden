import { createRoot } from "react-dom/client";
import { type DenDocument, sameDocuments } from "../model/documents";
import { DocumentCard } from "./document-card";

/** The card of a document, for the worlds that build their page by hand. */
export class DocumentBlock {
  readonly element = document.createElement("div");
  private readonly root = createRoot(this.element);
  private readonly sizes: ResizeObserver;
  private shown: DenDocument | null = null;
  /** Its next change of height is the one `toggled` told of. */
  private isToggled = false;

  constructor(
    private readonly on: {
      /** Its height changed: more was written, or its Markdown was set. */
      resized: () => void;
      /** Somebody opened or closed it. What they look at shouldn't move away. */
      toggled: (element: HTMLElement) => void;
    },
  ) {
    this.element.className = "den-document-place";
    this.sizes = new ResizeObserver(() => {
      if (!this.isToggled) on.resized();
      this.isToggled = false;
    });
    this.sizes.observe(this.element);
  }

  show(document: DenDocument): void {
    if (this.shown && sameDocuments([this.shown], [document])) return;
    this.shown = document;
    this.root.render(<DocumentCard document={document} onToggle={this.toggled} />);
  }

  private toggled = (): void => {
    this.isToggled = true;
    this.on.toggled(this.element);
  };

  destroy(): void {
    this.sizes.disconnect();
    this.element.remove();
    // A world is taken down inside an effect of the app's own React, which must finish first.
    setTimeout(() => this.root.unmount(), 0);
  }
}

/** The documents of one message, each with a block that stays the same while the message grows. */
export class DocumentBlocks {
  private readonly blocks: DocumentBlock[] = [];
  constructor(private readonly on: ConstructorParameters<typeof DocumentBlock>[0]) {}

  /** The block of the document at `index`. */
  at(index: number): HTMLElement {
    while (this.blocks.length <= index) this.blocks.push(new DocumentBlock(this.on));
    return (this.blocks[index] as DocumentBlock).element;
  }
  /** Shows what there is of them now. */
  show(documents: readonly DenDocument[] = []): void {
    documents.forEach((document, i) => {
      this.at(i);
      this.blocks[i]?.show(document);
    });
  }
  destroy(): void {
    for (const block of this.blocks.splice(0)) block.destroy();
  }
}
