/**
 * @module core/board/screen-limits
 * Pure numeric limits shared between screen-event validation and MCP tool
 * schemas so registering screen tools does not load Git/filesystem modules.
 */

export const SCREEN_TITLE_LIMIT = 120;
export const SCREEN_REASON_LIMIT = 300;
export const SCREEN_TEXT_LIMIT = 500;
export const SCREEN_NOTE_LIMIT = 300;
export const SCREEN_COMMENT_LIMIT = 500;
/** Longest path accepted, in characters. */
export const SCREEN_PATH_MAX_LENGTH = 1000;
