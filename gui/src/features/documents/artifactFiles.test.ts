import { describe, expect, it } from 'vitest';
import { artifactTitle, isAiArtifact } from './artifactFiles.js';

describe('artifact titles', () => {
  const names = ['feat/pantry-expires', 'Pantry expiry'];
  it.each([
    ['PLAN.md', 'feat/pantry-expires', 'Plan'],
    ['contextspace-knowledge.md', 'Workspace Knowledge — feat/pantry-expires', 'Knowledge'],
    ['AGENTS.md', 'Pantry expiry', 'AI instructions'],
    ['CLAUDE.md', ' PANTRY EXPIRY ', 'AI instructions'],
    ['GEMINI.md', 'Pantry expiry', 'AI instructions for Gemini'],
    ['.claude/skills/pantry/SKILL.md', 'Pantry expiry', 'Skill instructions'],
    ['.agents/skills/explain/SKILL.md', 'Explain on the Board', 'Explain on the Board'],
    ['PLAN.md', 'Pantry expiry rollout checklist', 'Plan'],
    ['docs/MIGRATION.md', ' Migrating to ledger-sdk 0.11 ', 'Migrating to ledger-sdk 0.11'],
    ['notes/currency-rollout.md', '', 'Currency rollout'],
    ['notes/pantry.md', 'Pantry expiry', 'Pantry expiry'],
  ])('titles %s with heading %s as %s', (path, title, expected) => {
    expect(artifactTitle(path, title, names)).toBe(expected);
  });
});

describe('AI artifact classification', () => {
  it.each(['PLAN.md', 'contextspace-knowledge.md'])('recognizes %s only at the workspace root', (path) => {
    expect(isAiArtifact(path)).toBe(true);
    expect(isAiArtifact(path, true)).toBe(false);
  });

  it.each([
    'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', './.AGENTS/review.md',
    '.claude\\agents\\review.md', '.gemini/commands/review.md', '.codex/review.md',
    '.github/copilot-instructions.md', '.github/instructions/review.md', '.github/agents/reviewer.agent.md',
    '.cursor/rules/review.md', 'skills/review/SKILL.md', 'tools/skills/review/SKILL.md',
  ])('recognizes %s in the workspace and in a repository', (path) => {
    expect(isAiArtifact(path)).toBe(true);
    expect(isAiArtifact(path, true)).toBe(true);
  });

  it.each([
    'docs/plan.md', 'notes/contextspace-knowledge.md', 'docs/AGENTS.md', 'notes/claude.md', 'docs/GEMINI.md',
    'docs/WORKSPACE.md', 'notes/release.instructions.md', 'copilot-instructions.md',
    'examples/test/SKILL.md', 'SKILL.md', 'skills.md', 'explain/x.md',
    'docs/.cursor/rules.md', 'docs/.github/instructions/review.md',
    '.contextspace/notes.md', '.github/pull_request_template.md', 'docs/MIGRATION.md',
  ])('keeps %s among artifacts for people', (path) => {
    expect(isAiArtifact(path)).toBe(false);
    expect(isAiArtifact(path, true)).toBe(false);
  });
});
