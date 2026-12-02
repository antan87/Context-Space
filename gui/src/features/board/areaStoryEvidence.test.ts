import { describe, expect, it } from 'vitest';
import { readStoryEvidence } from './areaStoryEvidence.js';

// The explicit history fields in DC2, AS2 and AS1f's evidence READMEs.
describe('readStoryEvidence', () => {
  it('reads named rounds, fixes and distinct sources in the numbered history', () => {
    const markdown = [
      '# DC2',
      '## Build, review and fix history',
      '1. **Build:** Gemini 4 Hydrogen xhigh (`/boost`). See [dc2-report.md](dc2-report.md).',
      '2. **Review round 1:** fresh Gemini 4 Neon. CHANGES REQUESTED, 4 findings: an edit was lost. See [review1.md](review1.md).',
      '3. **Fix 1:** Hydrogen. See [fix1.md](fix1.md) and [fix1-report.md](fix1-report.md).',
      '4. **Review round 2 (final):** a fresh Opus 5.5 reviewed the whole slice. See [review2.md](review2.md).',
      '5. **Coordinator look on the real app** found one issue with focus.',
    ].join('\n');
    expect(readStoryEvidence(markdown)).toEqual([
      { role: 'Build', actor: 'Gemini 4 Hydrogen xhigh', links: ['dc2-report.md'] },
      { role: 'Review 1', actor: 'Gemini 4 Neon', detail: 'Changes requested · 4 findings', reviewRound: '1', links: ['review1.md'] },
      { role: 'Fix 1', actor: 'Hydrogen', links: ['fix1.md', 'fix1-report.md'] },
      { role: 'Review 2', actor: 'Opus 5.5', reviewRound: '2', links: ['review2.md'] },
      { role: 'Real-app check', actor: 'Coordinator' },
    ]);
  });

  it('reads AS2 bylines, explicit review outcomes, fixes and checks', () => {
    const markdown = [
      '# AS2',
      '## How it was built and checked',
      '- **Build:** GPT-6.2 Sol: the design note, then the build.',
      '- **Review 1, Claude Opus:** CHANGES REQUESTED. Fixed in fix round 1 with 7 smaller slips.',
      '- **Review 2, Claude Opus (final):** ACCEPTED (`review2.md`).',
      '## Gates on the committed tree',
      '- **Full Board run** (`board-run.log`): 888 passed, 1 skipped, 0 failed, none new or flaky.',
      '- **`npm test`:** 7,211 passed, 8 skipped.',
      '## Pictures',
      'In `pictures/`, from a scratch copy of the real plan, reached through Board, then the Area, then the step:',
    ].join('\n');
    expect(readStoryEvidence(markdown)).toEqual([
      { role: 'Build', actor: 'GPT-6.2 Sol' },
      { role: 'Review 1', actor: 'Claude Opus', detail: 'Changes requested', reviewRound: '1' },
      { role: 'Fix 1' },
      { role: 'Review 2', actor: 'Claude Opus', detail: 'Accepted', reviewRound: '2' },
      { role: 'Full Board run', detail: '888 passed, 1 skipped, 0 failed' },
      { role: 'npm test', detail: '7,211 passed, 8 skipped' },
      { role: 'Real-app check' },
    ]);
  });

  it('reads the explicit AS1f builder field without expanding a collective review summary', () => {
    const markdown = [
      '# AS1f',
      '- **Built by:** GPT-6.2 Sol.',
      '- **Reviews:** three fresh read-only Sol reviews (`review1-3.md`).',
      '## How it was checked',
      '- **Review 1** found 2 more focus races, and review 2 found 2 more.',
      '- **Full Board run on the committed tree** (`board-run-3.log`): 893 passed, 1 skipped, 0 failed, none flaky.',
    ].join('\n');
    expect(readStoryEvidence(markdown)).toEqual([
      { role: 'Build', actor: 'GPT-6.2 Sol' },
      { role: 'Full Board run', detail: '893 passed, 1 skipped, 0 failed' },
    ]);
  });

  it('omits unsupported prose, code, comments, unknown names and outcomes', () => {
    const markdown = [
      '# Build by Einstein',
      'Review 1 by Ada was accepted.',
      '## Examples',
      '- **Build:** Ada Lovelace.',
      '## Build, review and fix history',
      '> - **Review 2, Emmy:** ACCEPTED.',
      '~~~',
      '- **Build:** Sofia.',
      '~~~',
      '<!--',
      '- **Build:** Grace.',
      '-->',
      '- **Build:** Unknown.',
      '- **Review 1:** feedback TBD. The file talks about being accepted in 12 places.',
      '- **Review 3:** ACCEPTED.',
      '## Gates',
      'Someone saw 42 passing tests.',
    ].join('\n');
    expect(readStoryEvidence(markdown)).toEqual([
      { role: 'Review 1', reviewRound: '1' },
      { role: 'Review 3', reviewRound: '3', detail: 'Accepted' },
    ]);
    expect(readStoryEvidence('An unrelated document.')).toEqual([]);
  });
});
