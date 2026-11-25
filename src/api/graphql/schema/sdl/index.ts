import { SDL_PART_1 } from "./part-1";
import { SDL_PART_2 } from "./part-2";
import { SDL_PART_3 } from "./part-3";
import { SDL_PART_4 } from "./part-4";
import { SDL_PART_5 } from "./part-5";

/**
 * The schema document, in parts so each file stays inside the line budget. A part is a
 * contiguous slice of the original text: every part after the first drops the leading
 * newline its own template literal adds, and the parts are joined with the blank line
 * that separated them, so the seam costs no whitespace.
 */
export const SDL = [SDL_PART_1, SDL_PART_2, SDL_PART_3, SDL_PART_4, SDL_PART_5]
  .map((part, index) => (index === 0 ? part : part.slice(1)))
  .join("\n");
