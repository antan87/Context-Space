import { useState } from 'react';
import { Check, Tag } from 'lucide-react';
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, Input, Spinner } from '../../design/index.js';
import { useCreateDomainPack } from '../../lib/api/queries.js';
import { toErrorMessage } from '../../lib/errors.js';
import type { DomainPack } from '../../types.js';
import { lines, type ShowToast } from './shared.js';

interface CreateCategoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  packs: readonly DomainPack[];
  /** Attaches the new category to the workspace. */
  onCreated: (id: string) => Promise<void>;
  showToast?: ShowToast;
}

/** Makes a category or trait. What was typed stays when the dialog is closed, until the category is created. */
export function CreateCategoryDialog({ open, onOpenChange, packs, onCreated, showToast }: CreateCategoryDialogProps) {
  const createPack = useCreateDomainPack();
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<'vertical' | 'trait'>('vertical');
  const [parent, setParent] = useState('');
  const [verifyCommand, setVerifyCommand] = useState('');
  const [rules, setRules] = useState('');
  const [repoName, setRepoName] = useState('');
  const [repoTarget, setRepoTarget] = useState<'edit' | 'reference'>('edit');
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (!id.trim() || !name.trim()) return;
    setSaving(true);
    try {
      const packId = id.trim().toLowerCase();
      const packRules = lines(rules);
      await createPack.mutateAsync({
        id: packId,
        name: name.trim(),
        description: description.trim(),
        categoryType: type,
        parent: type === 'vertical' && parent.trim() ? parent.trim() : undefined,
        verifyCommand: verifyCommand.trim() || undefined,
        rules: packRules.length > 0 ? packRules : undefined,
        microservices: repoName.trim() ? [{ name: repoName.trim(), target: repoTarget }] : undefined,
        tags: [packId, ...name.trim().toLowerCase().split(/\s+/).filter(Boolean)],
      });
      await onCreated(packId);
      onOpenChange(false);
      setId('');
      setName('');
      setDescription('');
      setParent('');
      setVerifyCommand('');
      setRules('');
      setRepoName('');
      showToast?.(`Created category "${name}" and attached to workspace!`, 'success');
    } catch (error) {
      showToast?.(toErrorMessage(error, 'Failed to create category tag'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Tag size={16} className="text-primary" />
            <span>Create Enterprise Category or Trait</span>
          </DialogTitle>
          <DialogDescription>
            Define a vertical business subsystem or horizontal cross-cutting trait with architectural invariants, microservice bindings, and verification commands.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3.5 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Name</label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Order Processing"
                size="sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Tag ID / Slug</label>
              <Input
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="e.g. orders"
                size="sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Type</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as 'vertical' | 'trait')}
                className="w-full h-7.5 px-2 text-xs rounded-md border border-border bg-background text-foreground"
              >
                <option value="vertical">Vertical Subsystem</option>
                <option value="trait">Horizontal Trait</option>
              </select>
            </div>
            {type === 'vertical' && (
              <div className="space-y-1">
                <label className="text-xs font-semibold text-foreground">Parent Category (optional)</label>
                <select
                  value={parent}
                  onChange={(e) => setParent(e.target.value)}
                  className="w-full h-7.5 px-2 text-xs rounded-md border border-border bg-background text-foreground"
                >
                  <option value="">None (Top-level vertical)</option>
                  {packs
                    .filter((p) => p.categoryType !== 'trait' && !p.parent)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (#{p.id})
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Description</label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief description of scope & responsibility"
              size="sm"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Verification Command</label>
            <Input
              value={verifyCommand}
              onChange={(e) => setVerifyCommand(e.target.value)}
              placeholder="e.g. npm test -- orders"
              size="sm"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2 space-y-1">
              <label className="text-xs font-semibold text-foreground">Microservice Binding (optional)</label>
              <Input
                value={repoName}
                onChange={(e) => setRepoName(e.target.value)}
                placeholder="e.g. orders-service"
                size="sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Target Mode</label>
              <select
                value={repoTarget}
                onChange={(e) => setRepoTarget(e.target.value as 'edit' | 'reference')}
                className="w-full h-7.5 px-2 text-xs rounded-md border border-border bg-background text-foreground"
              >
                <option value="edit">Edit (Worktree)</option>
                <option value="reference">Reference Only</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Architectural Invariants & Rules (one per line)</label>
            <textarea
              rows={3}
              value={rules}
              onChange={(e) => setRules(e.target.value)}
              placeholder="e.g. Order amounts must always include currency code and tax breakdown."
              className="w-full text-xs font-mono p-2 rounded-md border border-border bg-background text-foreground resize-y"
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="default"
            size="sm"
            disabled={!id.trim() || !name.trim() || saving}
            onClick={() => void create()}
          >
            {saving ? <Spinner size="sm" /> : <Check size={12} />}
            <span>Create Category</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
