/**
 * @module agent/asks-to-ship
 * Whether a question asks if the agent may push, merge, publish or release. The work is then done and stands still for a
 * yes, so a list shows it with its own icon. The rules were tried on the questions agents really asked, in English.
 */

const MAY_I = /\b(?:(?:may|shall|should|can|could) (?:i|we)|want me to|(?:like|need) me to|do you approve|(?:ok|okay|fine|ready)(?: for me)? to)\b/i;
/** As something to do: "the release check" and "a merge conflict" only name a thing. */
const SHIPS = /(?<!\b(?:the|a|an|no|this|that|its|new|next|last|nightly) )\b(?:merge|push|publish|release|deploy)(?:s|es)?\b|\bship (?:it|this|that|now|version|to)\b/i;
/** "Merge it now?" What is merged is named, so "Merge the two panels into one?" is another question. */
const SHIP_IT = /^(?:and )?(?:merge|push|publish|release|deploy|ship) (?:it|them|this|these|those|both|now|v?\d|#\d|prs?\b|pull requests?\b|main\b|(?:the |a )?(?:[\w-]+ )?(?:branch|pull request|fix|website|version|release|changes)\b)/i;
/** "Commit this and push it?" */
const THEN_SHIP = /^(?:commit|run|start|open|approve)\b/i;
const RELEASE_WAITS = /\brelease\b.*\bwait(?:s|ing) (?:for|on) your approval\b/is;

export function asksToShip(question: string | undefined): boolean {
  if (!question) return false;
  const asked = MAY_I.exec(question);
  if ((asked && SHIPS.test(question.slice(asked.index))) || RELEASE_WAITS.test(question)) return true;
  // "Merge it once it is green. OK?" is one question.
  return question.replace(/\.\s+(?=ok(?:ay)?\?)/gi, ', ').split(/(?<=[.!?:;])\s+/)
    .some((sentence) => sentence.endsWith('?') && (SHIP_IT.test(sentence) || (THEN_SHIP.test(sentence) && SHIPS.test(sentence))));
}
