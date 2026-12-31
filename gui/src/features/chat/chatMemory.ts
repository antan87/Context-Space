/**
 * What a chat looked like, kept after the dock lets its pane go, so that coming back draws it at once instead of
 * starting from nothing.
 */

/** Far more than anyone moves between, and still a bound. The least recently kept is forgotten first. */
const KEPT = 20;

export function keep<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > KEPT) map.delete(map.keys().next().value!);
}

/** Where a person who had scrolled up was: how far down, and from which item the chat was drawn. */
export interface ReadingPlace { top: number; from: number }

const places = new Map<string, ReadingPlace>();

export const readingPlace = (chat: string | undefined) => chat === undefined ? undefined : places.get(chat);

/** No place means the person was at the newest line. */
export function rememberPlace(chat: string, place: ReadingPlace | undefined) {
  if (place) keep(places, chat, place);
  else places.delete(chat);
}
