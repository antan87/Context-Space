import { checkAntigravityReviewRegistrations } from '../../antigravity-mcp.js';
import type { ChatHarness } from '../types.js';

// Existing reviewer adapter hook. Antigravity is not yet a chat catalogue entry.
export const antigravityReviewer: Pick<ChatHarness, 'mcp'> = {
  mcp: {
    beforeReviewer: (launch, cwd) => checkAntigravityReviewRegistrations(launch.command, cwd),
  },
};
