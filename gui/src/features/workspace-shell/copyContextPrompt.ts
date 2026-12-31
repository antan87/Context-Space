import { CLI_NAME, KNOWLEDGE_FILE } from '../../lib/brand.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import type { Feature } from '../../types.js';

/** Copies a first message for an AI that is not started from ContextSpace. True when it reached the clipboard. */
export function copyContextPrompt(ws: Feature): Promise<boolean> {
  const repoNames = ws.repos.map((r) => r.split(/[\\/]/).pop()).join(', ');
  const prompt = `You are an AI assistant helping with feature development.
We are working in a multi-repository workspace.

Workspace Metadata:
- Feature Branch: ${ws.branchName}
- Purpose & Context: ${ws.description?.trim() || ws.name || ws.branchName}
- Mapped Repositories: ${repoNames}

Core Instructions:
1. Read "AGENTS.md" at the workspace root first — it names the repos, how they depend on each other, which to change first, and how to verify each.
2. Search "${KNOWLEDGE_FILE}" for decisions and gotchas from earlier sessions rather than reading it whole, and record new ones with \`${CLI_NAME} knowledge add\`. "PLAN.md" is the plan: keep it true as you work.
3. Follow all project-specific rules in "CLAUDE.md", ".cursorrules", or "AGENTS.md" inside sub-repositories.
`;
  return safeCopyToClipboard(prompt);
}
