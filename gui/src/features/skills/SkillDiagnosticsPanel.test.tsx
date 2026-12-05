import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SkillDiagnosticsPanel } from './SkillDiagnosticsPanel.js';

it('distinguishes a skill left out of workspaces from a skill that failed to load', () => {
  const skipped = { id: 'stray', scope: 'global', code: 'unexpected-root-entry' as const, message: 'Move it into references/ or assets/.' };
  const html = renderToStaticMarkup(<SkillDiagnosticsPanel diagnostics={[
    skipped,
    { id: 'broken', scope: 'global', message: 'Invalid SKILL.md.' },
  ]} />);

  expect(html).toContain('left out of workspaces');
  expect(html.match(/not loaded/g)).toHaveLength(1);
});
