import { describe, expect, it } from 'vitest';
import { asksToShip } from './asks-to-ship.js';

describe('asksToShip', () => {
  it('knows a question whether the agent may push, merge, publish or release', () => {
    for (const question of ['Should I merge it into main?', 'May I merge #618 into main?', 'Shall I release ContextSpace 2.74.0 with this change?',
      'Do you want me to commit these changes, push the branch and open a draft pull request?', 'Is it OK to push the branch?', 'Ready for me to merge?',
      'Do you approve running the release command, which merges the version pull request and publishes 2.74.0?',
      "If 2.73.0 isn't out when you read this, may I run npm run release:ship to publish it?"]) expect(asksToShip(question), question).toBe(true);
  });

  it('knows the short way agents ask it in an alert', () => {
    for (const question of ['PR #709 (9017faf4) is green (15/15 checks) and MERGEABLE/CLEAN. Merge it and move to the next slice, or run a review first?',
      'Merge PR #535 now, and rebase & merge PR #536 once its CI is green?', 'The Board is built and tested. Push the branch and open a pull request?',
      'Merge pull request 680 (the Board) into main? All its checks pass.', 'Skills redesign: ship #441 now and redesign separately?',
      'Run release:ship to open & merge the version-bump PR?', 'The fix is PR #359. Merge it once its CI is green, then I rerun the release. OK?',
      'Release v2.41.0 is built and waiting for your approval in GitHub Actions.', 'May we merge #601 once all checks pass?']) expect(asksToShip(question), question).toBe(true);
  });

  it('is false for other questions, also when they only name a release or a merge', () => {
    for (const question of ['Do you want me to find out why the release check failed, or is another chat handling the release?', 'Should I fix the merge conflict first?',
      'Should I wireframe three phone screens: decision, proof and ship?', 'Should new features keep merging during the refactor?',
      "Merge the rail's Changes view and the chat's Code panel into one section, or add Code next to it?", 'Commit the fix on its branch (no push)?',
      'Release 2.70.0 is out. Which theme do you want next?', 'Which of the two should I build?', 'May I run npm test?', '', undefined]) expect(asksToShip(question), question).toBe(false);
  });
});
