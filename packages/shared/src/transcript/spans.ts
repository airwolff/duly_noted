// Imported by Node and by Deno (by relative path); keep relative imports on
// `.ts` extensions.
import type { Utterance } from '../segmentation/t-tokens.ts';

export function utteranceLine(u: Utterance): string {
  return u.speaker ? `${u.speaker}: ${u.text}` : u.text;
}

export function utterancesInSpan(
  utterances: Utterance[],
  startSec: number,
  endSec: number,
): Utterance[] {
  return utterances.filter((u) => u.start >= startSec * 1000 && u.start < endSec * 1000);
}

export function spanText(utterances: Utterance[], startSec: number, endSec: number): string {
  return utterancesInSpan(utterances, startSec, endSec).map(utteranceLine).join('\n');
}
