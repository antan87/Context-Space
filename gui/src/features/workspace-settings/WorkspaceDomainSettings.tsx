import { useState } from 'react';
import { Building2, Check, ChevronDown, Edit3, FolderGit2, Plus, ShieldCheck, SlidersHorizontal, Sparkles, Tag, Zap } from 'lucide-react';
import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { Button, Spinner } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { useDomainPacks, useWorkspaceDomainRules } from '../../lib/api/queries.js';
import { workspaceDraftKeys } from '../../lib/draftStorage.js';
import { cn } from '../../lib/utils.js';
import type { DomainPack, Feature } from '../../types.js';
import { CreateCategoryDialog } from './CreateCategoryDialog.js';
import { EditCategoryDialog } from './EditCategoryDialog.js';
import type { ShowToast } from './shared.js';

/** A brief being written, and the saved brief it started from: once that one changes, the text no longer applies. */
interface BriefDraft { from: string; text: string }
// Outside the component, because leaving the Overview unmounts it and must not lose what was being written.
const briefDrafts = new Map<string, BriefDraft>();

interface WorkspaceDomainSettingsProps {
  workspace: Feature;
  /** Whether it starts open, and a key that changes when it is asked for again. */
  open: boolean;
  openKey: string;
  /** The workspace itself changed: read the list of workspaces again. */
  onWorkspaceChanged?: () => Promise<void>;
  showToast?: ShowToast;
}

/** The workspace's brief, and the categories whose rules it follows. It reads them only while it is on screen. */
export function WorkspaceDomainSettings({ workspace, open, openKey, onWorkspaceChanged, showToast }: WorkspaceDomainSettingsProps) {
  const id = workspace.branchName;
  const { data: packs = [] } = useDomainPacks();
  const rulesQuery = useWorkspaceDomainRules(id);
  const rules = rulesQuery.isError ? undefined : rulesQuery.data;
  const assigned = rules?.assignedDomainPackIds || workspace.domainPacks || [];

  const savedBrief = workspace.description ?? '';
  const draftKey = workspaceDraftKeys(workspace).current;
  const [keptDraft, setKeptDraft] = useState(() => briefDrafts.get(draftKey));
  const draft = keptDraft?.from === savedBrief ? keptDraft.text : null;
  const setDraft = (text: string | null) => {
    const next = text === null ? undefined : { from: savedBrief, text };
    if (next) briefDrafts.set(draftKey, next);
    else briefDrafts.delete(draftKey);
    setKeptDraft(next);
  };
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<{ pack: DomainPack; open: boolean; opening: number } | null>(null);
  const openEditor = (pack: DomainPack) => setEditing((last) => ({ pack, open: true, opening: (last?.opening ?? 0) + 1 }));

  const readAgain = async () => {
    await rulesQuery.refetch();
    await onWorkspaceChanged?.();
  };
  const assign = (domainPacks: string[]) => apiFetch(`/api/workspace/${encodeURIComponent(id)}/domain-packs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domainPacks }),
  });

  const togglePack = async (packId: string) => {
    const next = assigned.includes(packId) ? assigned.filter((pack) => pack !== packId) : [...assigned, packId];
    try {
      await assign(next);
      await readAgain();
      showToast?.(`Updated domain packs (${next.length} active)`, 'success');
    } catch {
      showToast?.('Failed to update domain packs', 'error');
    }
  };

  const saveBrief = async () => {
    if (!draft?.trim()) return;
    setSaving(true);
    try {
      const saved = await apiFetch<{ newlyMatched?: string[] }>(`/api/workspace/${encodeURIComponent(id)}/update-spec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: draft.trim(), autoMatchDomains: true }),
      });
      setDraft(null);
      await readAgain();
      showToast?.(saved?.newlyMatched?.length
        ? `Specification saved! Auto-attached domain packs: ${saved.newlyMatched.join(', ')}`
        : 'Specification updated and context refreshed', 'success');
    } catch {
      showToast?.('Failed to update specification', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <details key={openKey} open={open} className="group/domain">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-foreground [&::-webkit-details-marker]:hidden">
          <span>Domain context: <span className="font-normal text-muted-foreground">optional rules for this kind of work</span></span>
          <ChevronDown aria-hidden="true" size={14} className="text-muted-foreground transition-transform group-open/domain:rotate-180" />
        </summary>
      <div className="space-y-3 border-t border-border/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap size={14} className="text-primary" />
            <h4 className="text-xs font-semibold text-foreground">
              Task brief & category rules
            </h4>
          </div>
          {draft === null ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setDraft(savedBrief)}
              className="h-6 px-2 text-xs gap-1 text-muted-foreground hover:text-foreground"
            >
              <Edit3 size={11} />
              <span>Edit brief</span>
            </Button>
          ) : (
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setDraft(null)}
                className="h-6 px-2 text-xs text-muted-foreground"
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() => void saveBrief()}
                className="h-6 px-2.5 text-xs gap-1 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold"
                disabled={saving}
              >
                {saving ? <Spinner size="sm" /> : <Check size={11} />}
                <span>Save & Match</span>
              </Button>
            </div>
          )}
        </div>

        {/* ENTERPRISE ORGANIZATION & DOMAIN PACK BADGES */}
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Organization Root Badge (if configured) */}
              {rules?.organization && (
                <div
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border border-border bg-muted text-foreground shadow-xs"
                  title={`Universal Root Conventions: ${rules.organization.name}. Commit pattern: ${rules.organization.commitMessagePattern}`}
                >
                  <Building2 size={11} className="text-primary shrink-0" />
                  <span>{rules.organization.name} Root</span>
                  <span className="text-xs px-1 py-0.2 rounded bg-muted text-muted-foreground font-mono">Conventions</span>
                </div>
              )}

              {/* Empty State */}
              {packs.length === 0 && !rules?.organization && (
                <span className="text-xs text-muted-foreground italic py-1">
                  No category or trait tags defined yet.
                </span>
              )}

              {/* Subsystem Verticals (Grouped with Children) */}
              {packs
                .filter((p) => p.categoryType !== 'trait' && (!p.parent || !packs.some((parent) => parent.id === p.parent)))
                .map((root) => {
                  const isRootAssigned = assigned.includes(root.id);
                  const children = packs.filter((c) => c.parent === root.id);
                  return (
                    <div key={root.id} className="inline-flex items-center rounded-lg border border-border/60 bg-muted/20 p-0.5 gap-1">
                      <div className="inline-flex items-center">
                        <button
                          type="button"
                          onClick={() => void togglePack(root.id)}
                          className={cn(
                            'inline-flex items-center gap-1 px-2 min-h-6 py-0.5 rounded-l-md text-xs font-medium transition-all cursor-pointer',
                            isRootAssigned
                              ? 'bg-muted text-success-foreground font-semibold shadow-xs'
                              : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                          )}
                          title={`${root.name}: ${root.description} (Click to toggle)`}
                        >
                          <Tag size={10} className={isRootAssigned ? 'text-success-foreground' : 'text-muted-foreground'} />
                          <span>{root.name}</span>
                          {!root.isTemplate && (
                            <span className="text-xs px-1 py-0.2 rounded bg-muted text-warning-foreground font-mono">custom</span>
                          )}
                          {isRootAssigned ? (
                            <span className="size-1.5 rounded-full bg-[var(--state-done)]" />
                          ) : (
                            <Plus size={10} className="opacity-50" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditor(root);
                          }}
                          className={cn(
                            'px-1 py-1 rounded-r-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer',
                            isRootAssigned ? 'bg-muted text-success-foreground/80 hover:text-foreground' : '',
                          )}
                          title={`Inspect & edit ${root.name} details`}
                          aria-label={`Inspect & edit ${root.name} details`}
                        >
                          <SlidersHorizontal size={10} />
                        </button>
                      </div>
                      {children.map((child) => {
                        const isChildAssigned = assigned.includes(child.id);
                        return (
                          <div key={child.id} className="inline-flex items-center">
                            <button
                              type="button"
                              onClick={() => void togglePack(child.id)}
                              className={cn(
                                'inline-flex items-center gap-1 px-1.5 min-h-6 py-0.5 rounded-l-md text-xs font-medium transition-all cursor-pointer border-y border-l',
                                isChildAssigned
                                  ? 'border-border bg-muted text-success-foreground font-semibold shadow-xs'
                                  : 'border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                              )}
                              title={`${child.name} (Inherits ${root.name}): ${child.description} (Click to toggle)`}
                            >
                              <span className="text-muted-foreground text-xs">↳</span>
                              <span>{child.name.replace(/^.*\s*›\s*/, '')}</span>
                              {!child.isTemplate && (
                                <span className="text-xs px-1 py-0.2 rounded bg-muted text-warning-foreground font-mono">custom</span>
                              )}
                              {isChildAssigned ? (
                                <span className="size-1.5 rounded-full bg-[var(--state-done)]" />
                              ) : (
                                <Plus size={9} className="opacity-50" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditor(child);
                              }}
                              className={cn(
                                'px-1 py-1 rounded-r-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer border-y border-r',
                                isChildAssigned ? 'border-border bg-muted text-success-foreground hover:text-foreground' : 'border-transparent',
                              )}
                              title={`Inspect & edit ${child.name} details`}
                              aria-label={`Inspect & edit ${child.name} details`}
                            >
                              <SlidersHorizontal size={9} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}

              {/* Horizontal Traits */}
              {packs
                .filter((p) => p.categoryType === 'trait')
                .map((trait) => {
                  const isAssigned = assigned.includes(trait.id);
                  return (
                    <div
                      key={trait.id}
                      className={cn(
                        'inline-flex items-center rounded-lg border transition-all p-0.5 gap-0.5',
                        isAssigned
                          ? 'border-border bg-muted text-muted-foreground shadow-xs'
                          : 'border-border/60 bg-muted/30 text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => void togglePack(trait.id)}
                        className="inline-flex items-center gap-1 px-2 min-h-6 py-0.5 rounded-l-md text-xs font-medium cursor-pointer"
                        title={`Cross-cutting Trait: ${trait.name} - ${trait.description} (Click to toggle)`}
                      >
                        <ShieldCheck size={11} className={isAssigned ? 'text-primary' : 'text-muted-foreground'} />
                        <span>{trait.name}</span>
                        <span className="text-xs px-1 py-0.2 rounded bg-muted text-muted-foreground font-mono">Trait</span>
                        {!trait.isTemplate && (
                          <span className="text-xs px-1 py-0.2 rounded bg-muted text-warning-foreground font-mono">custom</span>
                        )}
                        {isAssigned ? (
                          <span className="size-1.5 rounded-full bg-primary" />
                        ) : (
                          <Plus size={10} className="opacity-50" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditor(trait);
                        }}
                        className="p-1 rounded-r-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                        title={`Inspect & edit ${trait.name} details`}
                        aria-label={`Inspect & edit ${trait.name} details`}
                      >
                        <SlidersHorizontal size={10} />
                      </button>
                    </div>
                  );
                })}
            </div>

            {/* Add Category Button */}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setCreating(true)}
              className="h-6 px-2 text-xs gap-1 text-muted-foreground hover:text-foreground border border-dashed border-border/80"
            >
              <Plus size={11} />
              <span>New Category / Trait</span>
            </Button>
          </div>

          {/* SCOPED MICROSERVICES CONTAINER */}
          {((rules?.editRepos && rules.editRepos.length > 0) ||
            (rules?.referenceRepos && rules.referenceRepos.length > 0)) && (
            <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg bg-muted/40 border border-border/60 text-xs">
              <span className="font-semibold text-muted-foreground flex items-center gap-1 text-xs">
                <FolderGit2 size={12} className="text-primary" />
                <span>Scoped Microservices:</span>
              </span>
              {rules.editRepos?.map((repo) => (
                <span
                  key={repo}
                  className="px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 font-mono text-xs flex items-center gap-1 shadow-xs"
                  title="Active Worktree (Edit Mode)"
                >
                  <Edit3 size={10} />
                  <span>{repo}</span>
                  <span className="text-xs opacity-75 font-sans font-semibold">(edit)</span>
                </span>
              ))}
              {rules.referenceRepos?.map((repo) => (
                <span
                  key={repo}
                  className="px-2 py-0.5 rounded bg-muted text-muted-foreground border border-border/80 font-mono text-xs flex items-center gap-1"
                  title="Reference Mode (Read-only context)"
                >
                  <span>{repo}</span>
                  <span className="text-xs opacity-75 font-sans">(ref)</span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* SPEC CONTENT OR EDITOR */}
        {draft !== null ? (
          <div className="space-y-2 pt-1">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={5}
              placeholder="Describe the intended outcome and acceptance criteria. Attach detailed source documents in Plan."
              className="w-full text-xs font-mono p-3 rounded-lg border border-border/80 bg-background/80 text-foreground focus:outline-none focus:ring-1 focus:ring-primary leading-relaxed resize-y"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <Sparkles size={11} className="text-warning-foreground" />
                <span>Auto-detects subsystem domain tags upon saving</span>
              </span>
              <span>{draft.length} chars</span>
            </div>
          </div>
        ) : (
          <div className="text-xs leading-relaxed text-foreground/90 max-h-44 overflow-y-auto pr-1">
            {workspace.description ? (
              <ChatMarkdown content={workspace.description} />
            ) : (
              <div className="text-muted-foreground italic py-2">
                No task brief yet. Add a short outcome here and attach detailed sources in Plan.
              </div>
            )}
          </div>
        )}

        {/* ACTIVE SUBSYSTEM RULES & COMPLIANCE PREVIEW */}
        {rules?.allRules && rules.allRules.length > 0 && (
          <div className="mt-2 pt-2 border-t border-border/50 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                <ShieldCheck size={12} className="text-success-foreground" />
                <span>Active Rules & Verification ({rules.allRules.length})</span>
              </div>
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <span className="px-1 py-0.2 rounded bg-muted text-foreground">Org Root</span>
                <span>›</span>
                <span className="px-1 py-0.2 rounded bg-muted text-success-foreground">Verticals</span>
                <span>›</span>
                <span className="px-1 py-0.2 rounded bg-muted text-muted-foreground">Traits</span>
              </div>
            </div>
            <div className="space-y-1 max-h-28 overflow-y-auto pr-1">
              {rules.allRules.slice(0, 4).map((rule, idx) => (
                <div key={idx} className="text-xs text-muted-foreground flex items-start gap-1.5 leading-snug">
                  <span className="text-primary font-bold">›</span>
                  <span className="truncate">{rule}</span>
                </div>
              ))}
              {rules.allRules.length > 4 && (
                <div className="text-xs text-muted-foreground italic pl-3">
                  +{rules.allRules.length - 4} more domain rules active in AGENTS.md
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      </details>
      <CreateCategoryDialog open={creating} onOpenChange={setCreating} packs={packs} onCreated={togglePack} showToast={showToast} />
      {editing && (
        <EditCategoryDialog
          key={editing.opening}
          open={editing.open}
          onClose={() => setEditing((last) => last && { ...last, open: false })}
          pack={editing.pack}
          packs={packs}
          workspaceId={id}
          onSaved={readAgain}
          onDeleted={async (pack, reset) => {
            if (!reset && assigned.includes(pack.id)) await assign(assigned.filter((other) => other !== pack.id));
            await readAgain();
          }}
          showToast={showToast}
        />
      )}
    </>
  );
}
