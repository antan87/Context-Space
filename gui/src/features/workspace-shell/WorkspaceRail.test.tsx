import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { WorkspaceRail } from './WorkspaceRail.js';

vi.mock('./destinations.js', async (importOriginal) => {
  const destinations = await importOriginal<typeof import('./destinations.js')>();
  return {
    ...destinations,
    // Review opens in the Code window today. Exercise its configured rail item here.
    railSectionsFor: () => [...destinations.RAIL_SECTIONS, 'changes'],
  };
});

it('names what the Review, Sessions and Skills badges count', () => {
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(WorkspaceRail, {
      workspaceId: 'demo',
      section: 'board',
      badges: { changes: 3, sessions: 1, skills: 5 },
    })),
  );

  expect.soft(html).toContain('aria-label="Review, 3 files changed"');
  expect.soft(html).toContain('aria-label="Sessions, 1 running session"');
  expect.soft(html).toContain('aria-label="Skills, 5 skills"');
});
