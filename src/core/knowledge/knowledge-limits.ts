/**
 * @module core/knowledge/knowledge-limits
 * How long a knowledge entry may be. Kept apart from the knowledge code, so help texts can name the limits without loading it.
 */

/** Longest title of an entry, on one line. */
export const MAX_TITLE_CHARS = 60;

/**
 * Longest a single entry may be.
 *
 * The knowledge file is read by an assistant and only grows. One workspace
 * reached 44 KB — about 11,000 tokens, twenty times its own auto-loaded context
 * — across 21 entries averaging 1,200 characters, because each was written as a
 * write-up rather than a rule. 300 characters fits a rule plus the reason it
 * exists; anything longer belongs in a document the entry links to.
 */
export const MAX_ENTRY_CHARS = 300;
