import { useQueryClient } from '@tanstack/react-query';
import { API_BASE } from '../../lib/apiBase.js';
import { toErrorMessage } from '../../lib/errors.js';
import { createStore, useStore } from '../../lib/smallStore.js';

type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

interface StrategyEditor {
  selectedId: string | null;
  editing: boolean;
  name: string;
  content: string;
  /** What to look at when an AI tool reviews the strategy, and what it answered. */
  comment: string;
  analysis: string | null;
  suggestion: string | null;
  /** The tool the person chose for the review; until then the first one on this computer. */
  assistant: string | null;
  analyzing: boolean;
  saving: boolean;
  deleting: boolean;
}

/** Kept when the page is left: an unsaved strategy and a running review are there on return. */
const strategies = createStore<StrategyEditor>({
  selectedId: null, editing: false, name: '', content: '', comment: '', analysis: null, suggestion: null, assistant: null,
  analyzing: false, saving: false, deleting: false,
});

export function useStrategyEditor(showToast: ShowToast) {
  const queryClient = useQueryClient();

  const save = async () => {
    const { selectedId, name, content } = strategies.get();
    if (!name.trim() || !content.trim()) {
      showToast('Name and content are required.', 'error');
      return;
    }
    strategies.patch({ saving: true });
    try {
      const res = await fetch(`${API_BASE}/api/workflows/templates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedId,
          name,
          content,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        showToast('Strategy template saved successfully!', 'success');
        await queryClient.invalidateQueries({ queryKey: ['workflow-templates'] });
        strategies.patch({ selectedId: data.template.id });
        strategies.patch({ editing: false });
        strategies.patch({ analysis: null });
      } else {
        const err = await res.json();
        showToast(err.error || 'Failed to save template', 'error');
      }
    } catch (e) {
      showToast(toErrorMessage(e, 'Error saving template'), 'error');
    } finally {
      strategies.patch({ saving: false });
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this custom strategy template?')) {
      return;
    }
    strategies.patch({ deleting: true });
    try {
      const res = await fetch(`${API_BASE}/api/workflows/templates/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        showToast('Strategy template deleted successfully!', 'success');
        await queryClient.invalidateQueries({ queryKey: ['workflow-templates'] });
        strategies.patch({ selectedId: null });
        strategies.patch({ analysis: null });
      } else {
        const err = await res.json();
        showToast(err.error || 'Failed to delete template', 'error');
      }
    } catch (e) {
      showToast(toErrorMessage(e, 'Error deleting template'), 'error');
    } finally {
      strategies.patch({ deleting: false });
    }
  };

  const analyze = async (id: string, assistant: string) => {
    const { content, comment } = strategies.get();
    strategies.patch({ analyzing: true });
    strategies.patch({ analysis: null });
    strategies.patch({ suggestion: null });
    try {
      const res = await fetch(`${API_BASE}/api/workflows/templates/${encodeURIComponent(id)}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, assistant, comment }),
      });
      if (res.ok) {
        const data = await res.json();
        strategies.patch({ analysis: data.analysis });
        strategies.patch({ suggestion: data.suggestedImprovement || null });
        showToast('Strategy analysis completed successfully!', 'success');
      } else {
        const err = await res.json();
        showToast(err.error || 'Failed to analyze template using the selected assistant harness.', 'error');
      }
    } catch (e) {
      showToast(toErrorMessage(e, 'Error analyzing template'), 'error');
    } finally {
      strategies.patch({ analyzing: false });
    }
  };

  return { ...useStore(strategies), change: strategies.patch, save, remove, analyze };
}
