/**
 * Quiet suggestion chips above the chat message box when the workspace's branch has an open pull request.
 */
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
  // Once every question was asked there is nothing left to show, so stop reading the PR for it.
  const anyLeft = (['reviewer', 'changed', 'left'] as const).some((id) => !askedIds.has(id));
  const view = usePullRequest(workspaceId, pr, active && anyLeft);
  if (!pr || pr.state !== 'OPEN' || !view.data || view.data.state !== 'OPEN') return null;

  const visible = pullRequestSuggestions(view.data).filter(
    (chip) => !askedIds.has(chip.id) && !askedTexts.has(normalizeSuggestionText(chip.text)),
  );
  if (visible.length === 0) return null;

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
