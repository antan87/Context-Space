import { CheckCircle, Cpu, FolderOpen, PlusCircle, Trash2 } from 'lucide-react';

import { Badge } from '../components/ui/badge.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../components/ui/empty.js';
import { Input } from '../components/ui/input.js';
import { Label } from '../components/ui/label.js';
import { ScrollArea } from '../components/ui/scroll-area.js';
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../components/ui/select.js';
import { Spinner } from '../components/ui/spinner.js';
import { Textarea } from '../components/ui/textarea.js';
import { cn } from '../lib/utils.js';
import { useStrategyEditor } from '../features/strategies/useStrategyEditor.js';
import { useWorkflowTemplates } from '../lib/api/strategies.js';
import { useAiDetect } from '../lib/api/tools.js';
import { DEFAULT_HARNESS } from '../../../src/shared/harness-ids.js';

interface StrategiesPageProps {
  showToast: (msg: string, type?: 'success' | 'error' | 'info', dur?: number) => void;
}

export function StrategiesPage({ showToast }: StrategiesPageProps) {
  const { data: workflowTemplates = [] } = useWorkflowTemplates();
  const { data: aiAssistants = [] } = useAiDetect();
  const editor = useStrategyEditor(showToast);
  const { selectedId, editing, name, content, comment, analysis, suggestion, analyzing, saving, deleting, change } = editor;

  const selectedTemplate = workflowTemplates.find((template) => template.id === selectedId);
  const detectedHarnesses = aiAssistants.filter((ai) => ai.detected && ai.command);
  const assistant = editor.assistant ?? detectedHarnesses[0]?.name ?? DEFAULT_HARNESS;
  const selectedHarnessLabel =
    detectedHarnesses.find((ai) => ai.name === assistant)?.displayName ?? 'No Harness Found';

  return (
    <div className="mx-auto max-w-6xl animate-fade-in">
      <header className="mb-6 border-b border-border/70 pb-4">
        <h1 className="text-xl font-bold tracking-tight text-foreground">Team Collaboration Strategies</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          Predefine and review custom teamwork orchestration templates injected into workspaces' AGENTS.md files.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-6 text-left lg:grid-cols-12">
        <div className="flex flex-col gap-4 lg:col-span-4">
          <Card className="rounded-xl border border-border/80 bg-card/70 backdrop-blur-md p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Strategies</h3>
              <Button
                size="sm"
                onClick={() => {
                  change({
                    editing: true,
                    name: 'New Strategy',
                    content: '# New Strategy\n\nWrite custom teamwork rules here for subagent orchestration...',
                    selectedId: null,
                    analysis: null,
                  });
                }}
              >
                <PlusCircle size={12} /> Add New
              </Button>
            </div>

            <ScrollArea className="mt-4 max-h-[480px]">
              <div className="flex flex-col gap-2 pr-1">
                {workflowTemplates.map((template) => {
                  const isSelected = selectedId === template.id;
                  return (
                    <div
                      key={template.id}
                      className={cn(
                        'flex cursor-pointer flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors',
                        isSelected
                          ? 'border-primary bg-primary/5 ring-1 ring-primary/40'
                          : 'border-border bg-card hover:border-foreground/15 hover:bg-muted/40',
                      )}
                      onClick={() => {
                        change({ selectedId: template.id, editing: false, name: template.name, content: template.content, analysis: null });
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={cn('text-xs font-semibold', isSelected ? 'text-primary' : 'text-foreground')}>
                          {template.name}
                        </span>
                        <Badge variant={template.custom ? 'info' : 'secondary'} size="sm" className="font-mono uppercase">
                          {template.custom ? 'Custom' : 'Built-in'}
                        </Badge>
                      </div>
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {template.description}
                      </p>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          </Card>
        </div>

        <div className="flex flex-col gap-6 lg:col-span-8">
          {selectedId || editing ? (
            <Card className="flex flex-col gap-5 rounded-xl p-6 shadow-sm">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  {editing ? (
                    <div className="flex flex-col gap-2">
                      <Label className="text-sm">Strategy Name</Label>
                      <Input
                        type="text"
                        value={name}
                        onChange={(e) => change({ name: e.target.value })}
                        placeholder="e.g. Test-Driven Development"
                      />
                    </div>
                  ) : (
                    <div>
                      <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
                        {name}
                        {selectedTemplate?.custom && (
                          <Badge variant="info" className="font-mono uppercase">
                            Custom Template
                          </Badge>
                        )}
                      </h2>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {selectedTemplate?.description || 'Custom strategy template.'}
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex gap-2">
                  {editing ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (selectedId) {
                            const original = workflowTemplates.find((template) => template.id === selectedId);
                            if (original) {
                              change({ name: original.name, content: original.content });
                            }
                            change({ editing: false });
                          } else {
                            change({ editing: false });
                            if (workflowTemplates.length > 0) {
                              const first = workflowTemplates[0];
                              change({ selectedId: first.id, name: first.name, content: first.content });
                            }
                          }
                        }}
                      >
                        Cancel
                      </Button>
                      <Button size="sm" onClick={editor.save} disabled={saving}>
                        {saving ? 'Saving...' : 'Save Strategy'}
                      </Button>
                    </>
                  ) : (
                    <>
                      {selectedTemplate?.custom && (
                        <>
                          <Button variant="outline" size="sm" onClick={() => change({ editing: true })}>
                            Edit
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => void editor.remove(selectedId!)}
                            disabled={deleting}
                          >
                            <Trash2 size={12} /> Delete
                          </Button>
                        </>
                      )}
                      {!selectedTemplate?.custom && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            change({ editing: true, name: `${name} Copy`, selectedId: null, analysis: null });
                          }}
                        >
                          Duplicate & Customize
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <Label className="text-sm">Guidelines Markdown</Label>
                <Textarea
                  className="min-h-[250px] font-mono text-xs leading-relaxed"
                  value={content}
                  onChange={(e) => change({ content: e.target.value })}
                  disabled={!editing}
                  placeholder="Write cooperation guidelines in Markdown..."
                />
              </div>

              {!editing && selectedId && (
                <div className="flex flex-col gap-4 border-t border-border pt-5">
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                      <div className="flex flex-col">
                        <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <Cpu size={14} className="text-muted-foreground" /> AI Strategy Analysis
                        </span>
                        <span className="mt-0.5 text-xs text-muted-foreground">
                          Select an AI assistant harness installed on your system to inspect these guidelines.
                        </span>
                      </div>

                      <div className="flex w-full items-center justify-end gap-3 sm:w-auto">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                            Harness:
                          </span>
                          <Select
                            value={assistant}
                            disabled={detectedHarnesses.length === 0}
                            onValueChange={(value) =>
                              typeof value === 'string' && change({ assistant: value })
                            }
                          >
                            <SelectTrigger size="sm" className="w-44" aria-label="Harness">
                              <SelectValue>{selectedHarnessLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup alignItemWithTrigger={false}>
                              {detectedHarnesses.length > 0 ? (
                                detectedHarnesses.map((ai) => (
                                  <SelectItem key={ai.name} value={ai.name}>
                                    {ai.displayName}
                                  </SelectItem>
                                ))
                              ) : (
                                <SelectItem value="">No Harness Found</SelectItem>
                              )}
                            </SelectPopup>
                          </Select>
                        </div>

                        <Button
                          size="sm"
                          onClick={() => void editor.analyze(selectedId, assistant)}
                          disabled={analyzing || detectedHarnesses.length === 0}
                        >
                          {analyzing ? (
                            <>
                              <Spinner className="size-3" /> Inspecting...
                            </>
                          ) : (
                            <>
                              <Cpu size={12} /> Inspect Strategy
                            </>
                          )}
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Label className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                        Evaluation Focus / Instructions (Optional)
                      </Label>
                      <Textarea
                        className="min-h-[60px] text-xs leading-relaxed"
                        value={comment}
                        onChange={(e) => change({ comment: e.target.value })}
                        placeholder="e.g. Focus on checking if timeouts are handled well, check subagent roles coordination..."
                        disabled={analyzing}
                      />
                    </div>
                  </div>

                  {analysis && (
                    <div className="flex flex-col gap-4">
                      <ScrollArea className="max-h-[300px] rounded-xl border border-border bg-muted/40 p-5">
                        <div className="select-text whitespace-pre-wrap text-left text-xs leading-relaxed text-foreground">
                          {analysis}
                        </div>
                      </ScrollArea>
                      {suggestion && (
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            onClick={() => {
                              change({ content: suggestion, editing: true, suggestion: null, analysis: null });
                              showToast('Suggested improvements applied! Click Save to persist changes.', 'success');
                            }}
                          >
                            <CheckCircle size={14} /> Apply Suggested Improvements
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </Card>
          ) : (
            <div className="flex min-h-[400px] flex-col items-center justify-center">
              <Empty className="w-full max-w-md border border-dashed border-border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <FolderOpen />
                  </EmptyMedia>
                  <EmptyTitle>No strategy template selected</EmptyTitle>
                  <EmptyDescription>
                    Select a template from the list to view, edit, or analyze it, or add a new custom teamwork
                    workflow template.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
