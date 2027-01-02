export {
  classifyMarkdownLink, toWorkspaceRelative, type MarkdownLinkContext, type MarkdownLinkTarget,
} from '../../../src/shared/markdown-links.js';

/** GitHub-style heading slug so in-document `#anchor` links have a target. */
export function headingSlug(text: string) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}
