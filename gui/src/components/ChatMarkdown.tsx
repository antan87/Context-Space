import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { safeCopyToClipboard } from '../lib/clipboard.js';
import { SourceBlock } from './sourceLines.js';
import type { Element, Root } from 'hast';
import { sourceLineRange, type LineRange } from '../features/board/lineNotes.js';
import { Diagram } from './Diagram.js';
import { cn } from '../lib/utils.js';
import { classifyMarkdownLink, headingSlug, type MarkdownLinkContext } from './markdownLinks.js';

const remarkPlugins = [remarkGfm];

// Every URL is classified by `classifyMarkdownLink` below; nothing reaches the
// DOM unchecked, so the default transform (which blanks Windows paths) is not needed.
const keepUrl = (url: string) => url;

/** Lets links in a document open workspace files in the surrounding viewer. */
export interface MarkdownDocumentLinks extends MarkdownLinkContext {
  onOpenFile: (path: string, line?: number, opener?: HTMLElement | null) => void;
  fileUrl: (path: string) => string;
}

const MarkdownInLinkContext = createContext(false);

function markdownImageLabel(path: string, alt?: string): string {
  const cleanAlt = (alt ?? '').trim();
  if (cleanAlt) return cleanAlt;
  const clean = path.replace(/[\\/]+$/, '');
  const base = clean.split(/[\\/]/).pop() ?? clean;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

interface MarkdownCommentRange {
  start: number;
  end: number;
}

type SourceLayout = (blocks: LineRange[], children: React.ReactNode, comments: MarkdownCommentRange[]) => React.ReactNode;

interface ChatMarkdownProps {
  renderSource?: SourceLayout;
  document?: boolean;
  /** Pictures from the web stay text, so opening the text makes no request outside the app (an answer from explain/ on the Board). */
  localImagesOnly?: boolean;
  /** On a card: show pictures from the workspace instead of naming them. Pictures from the web stay named. */
  localPictures?: boolean;
  content: string;
  links?: MarkdownDocumentLinks;
  /**
   * The text sits on a card of the board, where a press on a link must not start a drag or a pan, and where only what opens
   * is a link: the web, and the files of the workspace. Mail and in-page links, anything else, and pictures are plain text,
   * and a heading is a bold line. The copy button of a code block does not start a drag either.
   */
  onCard?: boolean;
  /**
   * On a card: the card shows only the start of the text, so some of its links and buttons may be in the part that is cut off,
   * where they cannot be seen. None of them is a stop for the keyboard (the whole text is one press away, where all of them are).
   */
  cut?: boolean;
  /** Compact dialog/panel variant: keeps headings semantic and links intact, while scaling headings calmly to <= 15 px. */
  compact?: boolean;
  /** Optional renderer placed right after each paragraph when it contains links (used by chat answers for PR cards). */
  renderAfterParagraph?: (hrefs: string[]) => React.ReactNode;
}

function nodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return nodeText(node.props.children);
  return '';
}

function CodeBlock({ children, onCard = false, cut = false, ...props }: React.ComponentProps<'pre'> & { node?: unknown; onCard?: boolean; cut?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copyTimeoutRef = useRef<number | null>(null);
  const text = nodeText(children).replace(/\r?\n$/, '');

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  return (
    <div className="group/code relative my-3">
      <pre {...props} className={cn('m-0 overflow-x-auto rounded-lg border border-border/80 bg-muted/60 p-3.5 pr-9 text-xs font-mono text-foreground', props.className)}>
        {children}
      </pre>
      {text && (
        <button
          type="button"
          aria-label={copied ? 'Code copied' : 'Copy code block'}
          title={copied ? 'Copied' : 'Copy code'}
          tabIndex={cut ? -1 : undefined}
          className={cn('absolute right-2 top-2 flex size-6 cursor-pointer items-center justify-center rounded border border-border/70 bg-background/80 text-muted-foreground opacity-0 backdrop-blur-xs transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', onCard && 'nodrag nopan')}
          onClick={() => {
            void safeCopyToClipboard(text).then((ok) => {
              setCopied(ok);
              if (ok) {
                if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
                copyTimeoutRef.current = window.setTimeout(() => setCopied(false), 1500);
              }
            });
          }}
        >
          {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
        </button>
      )}
    </div>
  );
}

function LocalPath({ label, children }: { label: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-baseline gap-0.5">
      <span className="underline decoration-dotted underline-offset-2" title={label ? `Local path — not available in the app: ${label}` : undefined}>{children}</span>
      {label && (
        <button
          type="button"
          className="not-prose inline-flex size-4 translate-y-0.5 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={copied ? 'Path copied' : `Copy path ${label}`}
          title={copied ? 'Copied' : 'Copy path'}
          onClick={() => { void safeCopyToClipboard(label).then((ok) => { setCopied(ok); if (ok) setTimeout(() => setCopied(false), 1500); }); }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
        </button>
      )}
    </span>
  );
}

interface MarkdownRenderConfig {
  renderSource?: SourceLayout;
  links?: MarkdownDocumentLinks;
  onCard: boolean;
  cut: boolean;
  compact: boolean;
  scrollToAnchor: (id: string) => void;
  document?: boolean;
  localImagesOnly?: boolean;
  localPictures?: boolean;
  renderAfterParagraph?: (hrefs: string[]) => React.ReactNode;
}

const MarkdownRenderContext = createContext<MarkdownRenderConfig>({
  onCard: false,
  cut: false,
  compact: false,
  scrollToAnchor: () => {},
});

function makeHeading(Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6') {
  return function MarkdownHeading({ node, children, className, ...props }: React.ComponentProps<typeof Tag> & { node?: Element }) {
    const { onCard, compact } = useContext(MarkdownRenderContext);
    // On a card a heading is only a bold line: the card has its own title, and its ids would repeat from card to card.
    if (onCard) return <p className="font-semibold">{children}</p>;
    const compactClass = compact
      ? Tag === 'h1'
        ? 'mt-3 mb-1 first:mt-0 text-[15px] font-semibold leading-5 text-foreground'
        : 'mt-2.5 mb-1 first:mt-0 text-[14px] font-semibold leading-5 text-foreground'
      : undefined;
    return <SourceBlock node={node}><Tag id={headingSlug(nodeText(children)) || undefined} {...props} className={cn(className, compactClass)}>{children}</Tag></SourceBlock>;
  };
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function MarkdownAnchor({ node: _node, href, children, className, ...props }: React.ComponentProps<'a'> & { node?: unknown }) {
  const { links, onCard, cut, scrollToAnchor } = useContext(MarkdownRenderContext);
  const target = classifyMarkdownLink(href, links);
  // On a card only the web and the workspace's files are links: the rest is the text it says.
  if (onCard && !(target.kind === 'external' && !target.href.startsWith('mailto:')) && !(target.kind === 'workspace-file' && links)) return <>{children}</>;
  const linkClass = onCard ? cn(className, 'nodrag nopan') : className;
  const tabIndex = onCard && cut ? -1 : undefined;
  const wrapped = <MarkdownInLinkContext.Provider value={true}>{children}</MarkdownInLinkContext.Provider>;
  if (target.kind === 'anchor') {
    return <a {...props} className={linkClass} tabIndex={tabIndex} href={`#${target.id}`} onClick={(event) => {
      // The app routes on the hash, so letting this through would leave the page.
      event.preventDefault();
      scrollToAnchor(target.id);
    }}>{wrapped}</a>;
  }
  if (target.kind === 'external') {
    return <a {...props} className={linkClass} tabIndex={tabIndex} href={target.href} target="_blank" rel="noopener noreferrer">
      {wrapped}<ExternalLink aria-hidden="true" className="ml-0.5 inline size-3 align-baseline" /><span className="sr-only"> (opens outside the app)</span>
    </a>;
  }
  if (target.kind === 'workspace-file' && links) {
    return <a {...props} className={linkClass} tabIndex={tabIndex} href={links.fileUrl(target.path)} onClick={(event) => {
      event.preventDefault();
      links.onOpenFile(target.path, target.line, event.currentTarget);
    }}>{wrapped}</a>;
  }
  return <LocalPath label={target.kind === 'inert' ? target.label : target.path}>{wrapped}</LocalPath>;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function MarkdownImage({ node: _node, src, alt, className, ...props }: React.ComponentProps<'img'> & { node?: unknown }) {
  const { links, onCard, localImagesOnly, localPictures } = useContext(MarkdownRenderContext);
  const [failed, setFailed] = useState<string>();
  const insideLink = useContext(MarkdownInLinkContext);
  if (onCard && (!localPictures || failed === src)) return <>{`[image${alt ? `: ${alt}` : ''}]`}</>;
  const target = classifyMarkdownLink(typeof src === 'string' ? src : undefined, links && { ...links, resolveReferences: false });
  if (target.kind === 'external' && (localImagesOnly || onCard)) return <>{`[image${alt ? `: ${alt}` : ''}]`}</>;
  if (target.kind === 'external' && !target.href.startsWith('mailto:')) return <img {...props} className={className} src={target.href} alt={alt ?? ''} />;
  if (target.kind === 'workspace-file' && links) {
    const fileUrl = links.fileUrl(target.path);
    if (!fileUrl || insideLink) return <img {...props} className={className} src={fileUrl} alt={alt ?? ''} />;
    const label = markdownImageLabel(target.path, alt);
    return (
      <button
        type="button"
        data-markdown-image=""
        data-path={target.path}
        aria-label={label}
        title={label}
        className="not-prose my-2 inline-flex min-h-6 min-w-6 max-w-full cursor-pointer items-center justify-center rounded align-middle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        onClick={(event) => {
          links.onOpenFile(target.path, undefined, event.currentTarget);
        }}
      >
        <img {...props} className={cn(className, '!my-0 max-w-full rounded', onCard && 'max-h-60 min-h-6 min-w-6 border border-border object-contain')} src={fileUrl} alt={alt ?? ''}
          onError={onCard ? () => setFailed(src) : undefined} />
      </button>
    );
  }
  return <LocalPath label={target.kind === 'inert' ? target.label : ''}>{`[image${alt ? `: ${alt}` : ''}]`}</LocalPath>;
}

function MarkdownPre(props: React.ComponentProps<'pre'> & { node?: Element }) {
  const { onCard, cut } = useContext(MarkdownRenderContext);
  const code = React.Children.toArray(props.children)[0];
  if (React.isValidElement<{ className?: string }>(code) && code.props.className?.split(' ').includes('language-mermaid')) {
    return <SourceBlock node={props.node}><Diagram source={nodeText(props.children).replace(/\r?\n$/, '')} cut={cut}
      code={<CodeBlock {...props} onCard={onCard} cut={cut} />} /></SourceBlock>;
  }
  return <SourceBlock node={props.node}><CodeBlock {...props} onCard={onCard} cut={cut} /></SourceBlock>;
}

// React Markdown escapes raw HTML as text. Strip just the comments on that path, without
// touching Markdown source, decoded literal text, code spans or fenced code.
type DocumentRootData = NonNullable<Root['data']> & { commentRanges?: MarkdownCommentRange[] };
function rehypeDocumentComments() {
  return (tree: Root) => {
    const comments: MarkdownCommentRange[] = [];
    const visit = (node: Root | Root['children'][number]) => {
      if ((node.type as string) === 'raw' && 'value' in node && typeof node.value === 'string') {
        const offset = node.position?.start.offset;
        node.value = node.value.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment, index: number) => {
          if (offset !== undefined) comments.push({ start: offset + index, end: offset + index + comment.length });
          return '';
        });
      }
      if ('children' in node) node.children.forEach(visit);
    };
    visit(tree);
    const data: DocumentRootData = { ...tree.data, commentRanges: comments };
    tree.data = data;
  };
}

function MarkdownTable({ node, children, ...props }: React.ComponentProps<'table'> & { node?: Element }) {
  const { document } = useContext(MarkdownRenderContext);
  const table = <table {...props} className={document
    ? cn(props.className, 'w-full table-auto break-normal [overflow-wrap:normal]')
    : props.className
  }>{children}</table>;
  return <SourceBlock node={node}>
    {document ? (
      <div role="region" aria-label="Markdown table" tabIndex={0} data-markdown-table-scroll=""
        className="max-w-full overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        {table}
      </div>
    ) : table}
  </SourceBlock>;
}

// Read the same HAST that is about to render, stopping where SourceBlock owns a whole block.
type SourceLayoutData = NonNullable<Element['data']> & { readerSourceBlocks?: LineRange[]; commentRanges?: MarkdownCommentRange[] };
const sourceBlockTags = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'hr', 'blockquote', 'ul', 'ol', 'table']);
function rehypeSourceLayout() {
  return (tree: Root) => {
    const blocks: LineRange[] = [];
    const visit = (node: Root['children'][number]) => {
      if (node.type !== 'element') return;
      const range = sourceBlockTags.has(node.tagName) ? sourceLineRange(node.position) : null;
      if (range) blocks.push(range);
      else node.children.forEach(visit);
    };
    tree.children.forEach(visit);
    blocks.sort((a, b) => a.line - b.line);
    const data: SourceLayoutData = { readerSourceBlocks: blocks, commentRanges: (tree.data as DocumentRootData | undefined)?.commentRanges };
    tree.children = [{ type: 'element', tagName: 'div', properties: {}, data, children: tree.children.filter(node => node.type !== 'doctype') }];
  };
}
const sourceLayoutPlugins = [rehypeSourceLayout];
const documentPlugins = [rehypeDocumentComments];
const documentSourceLayoutPlugins = [rehypeDocumentComments, rehypeSourceLayout];
function MarkdownSourceLayout({ node, children, ...props }: React.ComponentProps<'div'> & { node?: Element }) {
  const { renderSource } = useContext(MarkdownRenderContext);
  const source = node?.data as SourceLayoutData | undefined;
  const blocks = source?.readerSourceBlocks;
  // This provider boundary adds no wrapper to the rendered document.
  if (renderSource && Array.isArray(blocks)) return <>{renderSource(blocks, children, source?.commentRanges ?? [])}</>;
  return <div {...props}>{children}</div>;
}

function collectHrefs(node: Element | undefined, out: string[] = []): string[] {
  if (!node) return out;
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    // Code is not a link to show; a nested list or paragraph shows its own links.
    if (['code', 'pre', 'ul', 'ol', 'p'].includes(child.tagName)) continue;
    if (child.tagName === 'a' && typeof child.properties?.href === 'string') {
      const href = child.properties.href;
      if (!out.includes(href)) out.push(href);
    } else {
      collectHrefs(child, out);
    }
  }
  return out;
}

/** A tight list item has no paragraph inside, so its own links get their cards here, after its words. */
function MarkdownListItem({ node, children, ...props }: React.ComponentProps<'li'> & { node?: Element }) {
  const { renderAfterParagraph } = useContext(MarkdownRenderContext);
  const tight = !node?.children.some((child) => child.type === 'element' && child.tagName === 'p');
  const after = renderAfterParagraph && tight ? renderAfterParagraph(collectHrefs(node)) : null;
  return <li {...props}>{children}{after}</li>;
}

function MarkdownParagraph({ node, children, ...props }: React.ComponentProps<'p'> & { node?: Element }) {
  const { renderAfterParagraph } = useContext(MarkdownRenderContext);
  const after = renderAfterParagraph ? renderAfterParagraph(collectHrefs(node)) : null;
  if (!after) return <SourceBlock node={node}><p {...props}>{children}</p></SourceBlock>;
  return (
    <SourceBlock node={node}>
      <p {...props}>{children}</p>
      {after}
    </SourceBlock>
  );
}

// Keep components identity constant across prop/link updates so live links are not unmounted while focused or returning focus.
const MARKDOWN_COMPONENTS: Components = {
  h1: makeHeading('h1'),
  h2: makeHeading('h2'),
  h3: makeHeading('h3'),
  h4: makeHeading('h4'),
  h5: makeHeading('h5'),
  h6: makeHeading('h6'),
  a: MarkdownAnchor,
  img: MarkdownImage,
  pre: MarkdownPre,
  hr: ({ node, ...props }) => <SourceBlock node={node}><hr {...props} /></SourceBlock>,
  p: MarkdownParagraph,
  li: MarkdownListItem,
  blockquote: ({ node, children, ...props }) => <SourceBlock node={node}><blockquote {...props}>{children}</blockquote></SourceBlock>,
  ul: ({ node, children, ...props }) => <SourceBlock node={node}><ul {...props}>{children}</ul></SourceBlock>,
  ol: ({ node, children, ...props }) => <SourceBlock node={node}><ol {...props}>{children}</ol></SourceBlock>,
  table: MarkdownTable,
};

const SOURCE_MARKDOWN_COMPONENTS: Components = { ...MARKDOWN_COMPONENTS, div: MarkdownSourceLayout };

// The links and the pull request cards can change while the text does not. They reach the drawn parts through the context,
// so the text is not taken apart again.
const FormattedText = React.memo(ReactMarkdown);

/** Formatting text is the slowest part of drawing it, so text that did not change is not formatted again: in a long chat that is every message but the last. */
export const ChatMarkdown = React.memo(function ChatMarkdown({ content, links, onCard = false, cut = false, compact = false, renderSource, document = false, localImagesOnly = false, localPictures = false, renderAfterParagraph }: ChatMarkdownProps) {
  const container = useRef<HTMLDivElement>(null);
  const scrollToAnchor = useCallback((id: string) => {
    container.current?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
  }, []);
  const renderConfig = useMemo<MarkdownRenderConfig>(
    () => ({ links, onCard, cut, compact, scrollToAnchor, renderSource, document, localImagesOnly, localPictures, renderAfterParagraph }),
    [links, onCard, cut, compact, scrollToAnchor, renderSource, document, localImagesOnly, localPictures, renderAfterParagraph],
  );

  const rehypePlugins = document ? (renderSource ? documentSourceLayoutPlugins : documentPlugins) : renderSource ? sourceLayoutPlugins : undefined;
  return (
    <div ref={container} className={`prose prose-sm max-w-none ${document ? 'min-w-0 break-words ' : ''}text-foreground prose-a:text-primary prose-code:text-foreground prose-headings:text-foreground prose-pre:border prose-pre:border-border prose-pre:bg-muted/50 prose-strong:text-foreground prose-li:marker:text-muted-foreground`}>
      <MarkdownRenderContext.Provider value={renderConfig}>
        <FormattedText rehypePlugins={rehypePlugins} remarkPlugins={remarkPlugins} urlTransform={keepUrl} components={renderSource ? SOURCE_MARKDOWN_COMPONENTS : MARKDOWN_COMPONENTS}>
          {content}
        </FormattedText>
      </MarkdownRenderContext.Provider>
    </div>
  );
});
