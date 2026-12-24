import { useState } from 'react';
import { Check, FolderGit2, Plus, RotateCcw, ShieldCheck, Sparkles, Tag, X } from 'lucide-react';
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, Input, Spinner } from '../../design/index.js';
import { useDeleteDomainPack, useSaveDomainPack } from './domainRequests.js';
import { useSkills } from '../skills/skillRequests.js';
import { toErrorMessage } from '../../lib/errors.js';
import { cn } from '../../lib/utils.js';
import type { DomainPack } from '../../types.js';
import { lines, type ShowToast } from './shared.js';

interface EditCategoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** The category as it was when the dialog opened: give each opening its own key. */
  pack: DomainPack;
  packs: readonly DomainPack[];
  workspaceId: string;
  onSaved: () => Promise<void>;
  /** The category is gone, or back to its built-in version when `reset`. */
  onDeleted: (pack: DomainPack, reset: boolean) => Promise<void>;
  showToast?: ShowToast;
}

export function EditCategoryDialog({ open, onClose, pack, packs, workspaceId, onSaved, onDeleted, showToast }: EditCategoryDialogProps) {
  const savePack = useSaveDomainPack();
  const deletePack = useDeleteDomainPack();
  const { data: skills = [] } = useSkills(workspaceId);
  const [name, setName] = useState(pack.name || '');
  const [description, setDescription] = useState(pack.description || '');
  const [type, setType] = useState<'vertical' | 'trait'>(pack.categoryType || 'vertical');
  const [parent, setParent] = useState(pack.parent || '');
  const [verifyCommand, setVerifyCommand] = useState(pack.verifyCommand || '');
  const [rules, setRules] = useState(pack.rules?.join('\n') ?? '');
  const [repos, setRepos] = useState<{ name: string; target: 'edit' | 'reference' }[]>(() => pack.microservices
    ? pack.microservices.map((repo) => ({ name: repo.name, target: repo.target || 'edit' }))
    : (pack.defaultRepos ?? []).map((repo) => ({ name: repo, target: 'edit' })));
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoTarget, setNewRepoTarget] = useState<'edit' | 'reference'>('edit');
  const [attached, setAttached] = useState<string[]>(pack.skills ?? []);
  const [newSkill, setNewSkill] = useState('');
  const [tags, setTags] = useState(pack.tags?.join(', ') ?? '');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const save = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      const packTags = tags.split(',').map((tag) => tag.trim().toLowerCase()).filter(Boolean);
      await savePack.mutateAsync({
        id: pack.id,
        name: name.trim(),
        description: description.trim(),
        categoryType: type,
        parent: type === 'vertical' ? parent.trim() : '',
        verifyCommand: verifyCommand.trim(),
        rules: lines(rules),
        microservices: repos,
        skills: attached,
        tags: packTags.length > 0 ? packTags : [pack.id],
      });
      await onSaved();
      showToast?.(`Tag "${name.trim()}" updated successfully`, 'success');
      onClose();
    } catch (error) {
      showToast?.(toErrorMessage(error, 'Failed to update tag'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const deleteOrReset = async () => {
    const reset = Boolean(pack.builtin && !pack.isTemplate);
    if (!window.confirm(`Are you sure you want to ${reset ? 'reset to built-in template' : 'delete'} the tag "${pack.name}"?`)) return;
    setDeleting(true);
    try {
      await deletePack.mutateAsync(pack.id);
      await onDeleted(pack, reset);
      showToast?.(reset ? `Reset "${pack.name}" to built-in defaults` : `Deleted tag "${pack.name}"`, 'success');
      onClose();
    } catch (error) {
      showToast?.(toErrorMessage(error, 'Failed to delete/reset tag'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPopup className="max-w-xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <div className="flex items-center justify-between pr-6">
            <DialogTitle className="flex items-center gap-2">
              {type === 'trait' ? (
                <ShieldCheck size={18} className="text-primary" />
              ) : (
                <Tag size={18} className="text-primary" />
              )}
              <span>Inspect & Edit {type === 'trait' ? 'Trait' : 'Category'}</span>
            </DialogTitle>
            <span
              className={cn(
                'text-xs px-2 py-0.5 rounded-full font-mono font-semibold border',
                pack.isTemplate
                  ? 'border-blue-500/30 bg-blue-500/10 text-blue-300'
                  : 'border-border bg-muted text-warning-foreground',
              )}
            >
              {pack.isTemplate ? 'Built-in Template' : 'Custom / Overridden'}
            </span>
          </div>
          <DialogDescription>
            View and configure full details: architectural invariants, verification command, scoped microservices, and attached agent skills.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-4 py-2 overflow-y-auto flex-1 pr-1">
          {/* Name & ID Slug */}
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
                value={pack.id}
                disabled
                size="sm"
                className="bg-muted/50 font-mono text-xs cursor-not-allowed"
              />
            </div>
          </div>

          {/* Type & Parent */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Category Type</label>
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
                <label className="text-xs font-semibold text-foreground">Parent Category</label>
                <select
                  value={parent}
                  onChange={(e) => setParent(e.target.value)}
                  className="w-full h-7.5 px-2 text-xs rounded-md border border-border bg-background text-foreground"
                >
                  <option value="">None (Top-level vertical)</option>
                  {packs
                    .filter((p) => p.categoryType !== 'trait' && !p.parent && p.id !== pack.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (#{p.id})
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>

          {/* Description */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Description</label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief description of scope & responsibility"
              size="sm"
            />
          </div>

          {/* Architectural Invariants & Rules */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-foreground">Architectural Invariants & Rules</label>
              <span className="text-xs text-muted-foreground">Injected into workspace AGENTS.md</span>
            </div>
            <textarea
              rows={4}
              value={rules}
              onChange={(e) => setRules(e.target.value)}
              placeholder="e.g. Orders must be signed before publishing to event bus.&#10;Amounts must include ISO-4217 currency code."
              className="w-full text-xs font-mono p-2 rounded-md border border-border bg-background text-foreground resize-y leading-relaxed"
            />
          </div>

          {/* Verification Command */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-foreground">Mechanical Verification Command</label>
              <span className="text-xs text-muted-foreground">Runs during verification gates</span>
            </div>
            <Input
              value={verifyCommand}
              onChange={(e) => setVerifyCommand(e.target.value)}
              placeholder="e.g. npm test -- orders"
              size="sm"
              className="font-mono text-xs"
            />
          </div>

          {/* Scoped Microservices */}
          <div className="space-y-2 p-3 rounded-lg bg-muted/20 border border-border/60">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <FolderGit2 size={13} className="text-primary" />
                <span>Scoped Microservices ({repos.length})</span>
              </label>
              <span className="text-xs text-muted-foreground">Worktrees created when tag attached</span>
            </div>

            {repos.length > 0 && (
              <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                {repos.map((ms, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between px-2 py-1 rounded bg-card border border-border/60 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-medium text-foreground">{ms.name}</span>
                      <span
                        className={cn(
                          'text-xs px-1.5 py-0.2 rounded font-semibold',
                          ms.target === 'edit'
                            ? 'bg-primary/15 text-primary border border-primary/20'
                            : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {ms.target === 'edit' ? 'Edit (Worktree)' : 'Reference'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setRepos((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1 text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                      title="Remove microservice binding"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <Input
                value={newRepoName}
                onChange={(e) => setNewRepoName(e.target.value)}
                placeholder="Microservice repo name (e.g. orders-service)"
                size="sm"
                className="flex-1 text-xs font-mono"
              />
              <select
                value={newRepoTarget}
                onChange={(e) => setNewRepoTarget(e.target.value as 'edit' | 'reference')}
                className="h-7.5 px-2 text-xs rounded-md border border-border bg-background text-foreground"
              >
                <option value="edit">Edit (Worktree)</option>
                <option value="reference">Reference Only</option>
              </select>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!newRepoName.trim()}
                onClick={() => {
                  if (!newRepoName.trim()) return;
                  setRepos((prev) => [
                    ...prev,
                    { name: newRepoName.trim(), target: newRepoTarget },
                  ]);
                  setNewRepoName('');
                }}
                className="h-7.5 text-xs shrink-0"
              >
                <Plus size={11} className="mr-1" />
                Add
              </Button>
            </div>
          </div>

          {/* Attached Skills */}
          <div className="space-y-2 p-3 rounded-lg bg-muted/20 border border-border/60">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Sparkles size={13} className="text-primary" />
                <span>Attached Skills ({attached.length})</span>
              </label>
              <span className="text-xs text-muted-foreground">Auto-activated when tag is selected</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 min-h-7">
              {attached.length === 0 ? (
                <span className="text-xs text-muted-foreground italic">No attached skills.</span>
              ) : (
                attached.map((skId) => {
                  const skillObj = skills.find((s) => s.id === skId);
                  return (
                    <span
                      key={skId}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs bg-primary/10 text-primary border border-primary/20 font-medium"
                    >
                      <span>{skillObj?.title || skillObj?.name || skId}</span>
                      <button
                        type="button"
                        onClick={() => setAttached((prev) => prev.filter((id) => id !== skId))}
                        className="hover:text-destructive cursor-pointer ml-0.5"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  );
                })
              )}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <select
                value={newSkill}
                onChange={(e) => setNewSkill(e.target.value)}
                className="flex-1 h-7.5 px-2 text-xs rounded-md border border-border bg-background text-foreground"
              >
                <option value="">Select a skill to attach...</option>
                {skills
                  .filter((s) => !attached.includes(s.id))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || s.name} ({s.id})
                    </option>
                  ))}
              </select>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!newSkill}
                onClick={() => {
                  if (!newSkill) return;
                  setAttached((prev) => [...prev, newSkill]);
                  setNewSkill('');
                }}
                className="h-7.5 text-xs shrink-0"
              >
                <Plus size={11} className="mr-1" />
                Attach Skill
              </Button>
            </div>
          </div>

          {/* Tags / Keywords */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Discovery Tags (comma-separated)</label>
            <Input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="e.g. economy, finance, invoicing"
              size="sm"
              className="font-mono text-xs"
            />
          </div>
        </DialogPanel>

        <DialogFooter className="flex items-center justify-between sm:justify-between w-full pt-3 border-t">
          <div>
            {(!pack.builtin || !pack.isTemplate) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void deleteOrReset()}
                disabled={deleting || saving}
                className="text-destructive hover:bg-destructive/10 border-destructive/30 text-xs gap-1.5"
              >
                {deleting ? (
                  <Spinner size="sm" />
                ) : (
                  <RotateCcw size={12} />
                )}
                <span>
                  {pack.builtin ? 'Reset to Defaults' : 'Delete Tag'}
                </span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={!name.trim() || saving}
              onClick={() => void save()}
              className="gap-1.5"
            >
              {saving ? <Spinner size="sm" /> : <Check size={12} />}
              <span>Save Changes</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
