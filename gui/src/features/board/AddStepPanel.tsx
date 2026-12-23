/** The line under an Area's header to add a step to it. */

import { Button, Input } from '../../design/index.js';
import type { BoardArea } from './areas/types.js';
import type { AddStep } from './useAddStep.js';

export function AddStepPanel({ area, addStep }: { area: BoardArea; addStep: AddStep }) {
  return (
    <div data-testid="area-add-step-panel" className="border-b border-border bg-card px-3 py-2">
      <form
        data-testid="area-add-step-form"
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void addStep.submit(area);
        }}
      >
        <Input
          autoFocus
          data-testid="area-add-step-input"
          aria-label="New step description"
          placeholder={`Add step to ${area.data.title}…`}
          value={addStep.text}
          onChange={(e) => addStep.setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              addStep.close();
            }
          }}
          className="min-h-[28px] h-7 flex-1 text-[12.5px] px-2.5 py-1 min-w-[200px]"
        />
        <Button
          size="xs"
          type="submit"
          data-testid="area-add-step-submit"
          disabled={addStep.pending || !addStep.text.trim()}
          className="min-h-[24px] text-[12.5px] px-3 cursor-pointer"
        >
          {addStep.pending ? 'Adding…' : 'Add'}
        </Button>
        <Button
          size="xs"
          type="button"
          variant="ghost"
          data-testid="area-add-step-cancel"
          onClick={addStep.close}
          className="min-h-[24px] text-[12.5px] px-2.5 cursor-pointer"
        >
          Cancel
        </Button>
        {addStep.error && <p role="alert" className="w-full text-[12.5px] text-destructive">{addStep.error}</p>}
      </form>
    </div>
  );
}
