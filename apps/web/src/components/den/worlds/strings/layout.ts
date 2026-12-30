import type { DoingCue } from "../../talk/doing-cue";
import type { Answers } from "./answers";
import type { Composer } from "./composer";
import type { Controls } from "./controls";
import type { Conversation } from "./conversation";
import { boxOf, within } from "./dom";
import { type Box, clamp } from "./math";
import type { WordsPlace } from "./reaching";
import type { Space } from "./space";

export interface Words {
  root: HTMLElement;
  /** The column the conversation stands in. */
  column: HTMLElement;
  conversation: Conversation;
  answers: Answers;
  doing: DoingCue;
  composer: Composer;
  controls: Controls;
}

/** The top of the conversation fades out over this many pixels. */
const FADE = 14;

/** Measures the words, for everything that has to find its way around them. */
export function measureWords(words: Words, space: Space): WordsPlace {
  const { root, column, conversation, answers, controls } = words;
  const { left, right } = boxOf(root, column);
  const box: Box = {
    left,
    right,
    top: boxOf(root, conversation.log).top + FADE,
    bottom: boxOf(root, controls.element).bottom,
  };
  const first = answers.first();
  const at = first && boxOf(root, first);
  const { need } = answers;
  return {
    box,
    lines: linesOf(words),
    // Just before the first answer, in the margin.
    answers: at && { x: left - (space.narrow ? 13 : 24), y: (at.top + at.bottom) / 2 },
    askedFor: need?.workId ?? null,
    writingY: boxOf(root, words.composer.element).bottom,
    opening: openingFor(box, space),
  };
}

function linesOf({ root, conversation, answers, doing, composer, controls }: Words): Box[] {
  const lines = [...conversation.lines(), ...answers.lines()].map((rect) => within(root, rect));
  if (doing.isOn) lines.push(boxOf(root, doing.element));
  // The field runs across the whole column, its text doesn't.
  const field = boxOf(root, composer.field);
  const size = Number.parseFloat(getComputedStyle(composer.field).fontSize);
  const letters = (composer.field.value || composer.field.placeholder).length;
  lines.push({ ...field, right: Math.min(field.right, field.left + 4 + letters * size * 0.5) });
  for (const part of controls.element.children) {
    const control = boxOf(root, part);
    if (control.right > control.left + 1)
      lines.push({ ...control, top: control.top + 10, bottom: control.bottom - 8 });
  }
  return lines;
}

/** The opening around the words: roomy, and as close to the middle of the view as they allow. */
function openingFor(box: Box, space: Space): WordsPlace["opening"] {
  const height = box.bottom - box.top;
  const halfHeight = Math.max(height * 0.65 + 14, space.height * 0.235);
  const spare = halfHeight - height * 0.62 - 10;
  const middle = (box.top + box.bottom) / 2 - space.centerY;
  const halfWidth = ((box.right - box.left) / 2) * 1.33 + Math.min(34, space.width * 0.02);
  return {
    x: 0,
    y: clamp(-space.height * 0.012, middle - spare, middle + spare),
    halfWidth: Math.max(150, halfWidth),
    halfHeight,
  };
}
