/**
 * Quiet suggestion chips above the chat message box when the workspace's branch has an open pull request.
 */
import { useEffect, useState } from 'react';
import { chipClass } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { usePullRequest, type PullRequestListItem } from './pullRequests.js';
import {
  normalizeSuggestionText,
  pullRequestSuggestions,
  type PullRequestSuggestion,
} from './pullRequestLinks.js';

export interface PullRequestSuggestionsProps {
  workspaceId: string;
  pr: PullRequestListItem | null;
  active: boolean;
  disabled: boolean;
  askedIds: ReadonlySet<string>;
  askedTexts: ReadonlySet<string>;
  onAsk: (id: PullRequestSuggestion['id'], text: string) => void;
}

export function PullRequestSuggestions({
  workspaceId,
  pr,
  active,
  disabled,
  askedIds,
  askedTexts,
  onAsk,
}: PullRequestSuggestionsProps) {
  // With no question left to show, stop reading the PR for the chips. The PR view and the cards share this read,
  // so a newer read from them (a reviewer's first comment, say) still brings a chip back.
  const [nothingLeft, setNothingLeft] = useState(false);
  const view = usePullRequest(workspaceId, pr, active && !nothingLeft);
  const visible = view.data
    ? pullRequestSuggestions(view.data).filter(
      (chip) => !askedIds.has(chip.id) && !askedTexts.has(normalizeSuggestionText(chip.text)),
    )
    : null;
  const empty = visible !== null && visible.length === 0;
  useEffect(() => setNothingLeft(empty), [empty]);
  if (!pr || pr.state !== 'OPEN' || !view.data || view.data.state !== 'OPEN' || !visible || visible.length === 0) return null;

  return (
    <div
      data-testid="pr-suggestion-chips"
      role="group"
      aria-label="Pull request questions"
      className="mb-1.5 flex flex-wrap gap-1.5"
    >
      {visible.map((chip) => (
        <button
          key={chip.id}
          type="button"
          disabled={disabled}
          title={chip.text}
          className={cn(chipClass(), 'max-w-full truncate text-xs')}
          onClick={() => onAsk(chip.id, chip.text)}
        >
          {chip.text}
        </button>
      ))}
    </div>
  );
}
