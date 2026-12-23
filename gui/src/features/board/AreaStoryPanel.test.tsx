import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes as HtmlTree } from 'parse5';
import { describe, expect, it } from 'vitest';

import { AreaStoryPanel } from './AreaStoryPanel.js';
import type { AreaStoryView, StoryEntry } from './areaStory.js';
import type { BoardArea } from './areas/types.js';
import { BoardActionsContext, type BoardActions } from './boardActions.js';

const ACTIONS: BoardActions = {
  workspaceId: 'demo',
  workspaceRoot: '/tmp/demo',
  readOnly: false,
  repos: [],
  openFile: () => {},
  askInCLI: () => {},
  setNow: async () => true,
  nowKeys: new Set(['store-the-draft', 'db4b']),
};

const AREA: BoardArea = {
  id: 'checkpoint:drafts',
  kind: 'checkpoint',
  checkpointKey: 'drafts',
  data: {
    kind: 'checkpoint',
    title: 'Drafts',
    done: false,
    stepsDone: 0,
    stepsTotal: 1,
    steps: [],
    moreSteps: 0,
    waiting: [],
    moreWaiting: 0,
  },
  items: [],
  planItems: { steps: [], decisions: [], waitingKeys: [] },
} as unknown as BoardArea;

// Read the parsed DOM's text nodes in this Node-only test.
function textContent(node: HtmlTree.Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value;
  return 'childNodes' in node ? node.childNodes.map(textContent).join('') : '';
}

function renderStory(entry: StoryEntry, actions: BoardActions = ACTIONS): string {
  const story: AreaStoryView = {
    groups: [{ id: entry.group, title: 'Steps', entries: [entry] }],
    entries: [entry],
    arrival: entry.id,
  };
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          BoardActionsContext.Provider,
          { value: actions },
          createElement(AreaStoryPanel, {
            area: AREA,
            story,
            kept: entry.id,
            keptId: entry.id,
            onKeep: () => {},
            width: 1100,
            targetCard: null,
            files: [],
          }),
        ),
      ),
    ),
  );
}

describe('AreaStoryPanel Ask button', () => {
  it('renders a quiet, small "Ask" chat button after "Work on this now" on a step', () => {
    const html = renderStory({
      id: 'row:step:store-the-draft',
      group: 'open',
      kind: 'step',
      state: 'next',
      title: 'Store the draft',
      text: 'Store the draft',
      stepKey: 'store-the-draft',
      done: false,
      items: [],
      meta: '',
      fresh: 0,
    });

    expect(html).not.toContain('Ask about this');
    const match = html.match(/<button[^>]*aria-label="Ask in chat about &quot;Store the draft&quot;"[^>]*>[\s\S]*?<\/button>/);
    expect(match).not.toBeNull();
    const buttonHtml = match![0];
    expect(buttonHtml).toContain('title="Ask in chat about &quot;Store the draft&quot;"');
    expect(buttonHtml).toContain('h-7');
    expect(buttonHtml).toContain('border-transparent');
    expect(buttonHtml).toContain('text-muted-foreground');
    expect(buttonHtml).toContain('lucide-message-square');
    expect(buttonHtml).not.toContain('lucide-terminal');
    // One short visible word beside the icon; the accessible name says what it asks about and starts with that word.
    expect(textContent(parseFragment(buttonHtml)).trim()).toBe('Ask');
    // Placed after "Work on this now".
    expect(html.indexOf(buttonHtml)).toBeGreaterThan(html.indexOf('data-testid="story-step-now"'));
  });

  it('uses the visible step headline in the Ask accessible name and tooltip when shortened', () => {
    const html = renderStory({
      id: 'row:step:db4b',
      group: 'earlier',
      kind: 'step',
      state: 'done',
      label: 'DB4b',
      title: 'A picture or document linked to its step by id (card.add with path and step) sits on that step',
      headline: 'A picture or document linked to its step by id',
      stepKey: 'db4b',
      done: true,
      items: [],
      meta: '',
      fresh: 0,
    });

    expect(html).toContain('aria-label="Ask in chat about &quot;A picture or document linked to its step by id&quot;"');
    expect(html).toContain('title="Ask in chat about &quot;A picture or document linked to its step by id&quot;"');
    expect(html).not.toContain('Ask about this');
  });

  it('renders the same quiet "Ask" button on a waiting question', () => {
    const html = renderStory({
      id: 'decision:tz',
      group: 'waiting',
      kind: 'decision',
      state: 'waiting',
      title: 'Which time zone?',
      decision: { key: 'tz', question: 'Which time zone?', suggested: ['UTC', 'Local'] },
      items: [],
      meta: '2 suggested answers',
      fresh: 0,
    });

    const match = html.match(/<button[^>]*aria-label="Ask in chat about &quot;Which time zone\?&quot;"[^>]*>[\s\S]*?<\/button>/);
    expect(match).not.toBeNull();
    const buttonHtml = match![0];
    expect(buttonHtml).toContain('title="Ask in chat about &quot;Which time zone?&quot;"');
    expect(buttonHtml).toContain('h-7');
    expect(buttonHtml).toContain('lucide-message-square');
    expect(textContent(parseFragment(buttonHtml)).trim()).toBe('Ask');
    expect(html).not.toContain('Ask about this');
  });

  it('omits the Ask button on a loose entry or when read-only', () => {
    const loose = renderStory({
      id: 'lane:board',
      group: 'loose',
      kind: 'loose',
      state: 'loose',
      title: 'Not tied to a step',
      items: [],
      sections: [],
      meta: '',
      fresh: 0,
    });
    expect(loose).not.toContain('Ask in chat about');

    const readOnly = renderStory({
      id: 'row:step:store-the-draft',
      group: 'open',
      kind: 'step',
      state: 'next',
      title: 'Store the draft',
      stepKey: 'store-the-draft',
      done: false,
      items: [],
      meta: '',
      fresh: 0,
    }, { ...ACTIONS, readOnly: true });
    expect(readOnly).not.toContain('Ask in chat about');
  });
});
