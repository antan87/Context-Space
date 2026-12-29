import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { GlobalSkill, GlobalSkillsReport, GlobalSkillSource } from '../../../../src/shared/global-skills.js';
import { Button, Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle, Input } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { Choice, Muted, NOT_REPORTED, Sub } from './parts.js';
import { coverage, matches, skillGroups, type CoveredSkill, type SkillFilter } from './skillCoverage.js';
import { skillTokens, type ToolRow } from './tokenUsage.js';

type Measure = 'indexTokens' | 'fullTokens';
const FILTERS: readonly (readonly [SkillFilter, string])[] = [
  ['all', 'All global'], ['shared', 'Shared'], ['one', 'In one tool'], ['differs', 'Sizes differ'], ['every', 'In every tool'],
];
const SOURCES: Record<GlobalSkillSource, string> = { builtin: 'Built in', personal: 'Added by you', account: 'From your account', plugin: 'Plugin', linked: 'Linked' };
const about = (count: number) => `~${count.toLocaleString()}`;

function SkillDetails({ skill, tools, open, onClose }: { skill: CoveredSkill | undefined; tools: readonly ToolRow[]; open: boolean; onClose: () => void }) {
  const nameOf = (id: string) => tools.find((tool) => tool.id === id)?.name ?? id;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      {skill && (
        <DialogPopup>
          <DialogHeader>
            <DialogTitle className="break-words pr-8">{skill.name}</DialogTitle>
            <DialogDescription>
              {skill.differs ? 'The sizes differ, so these are not the same file. The tools may act differently.'
                : skill.tools.length > 1 ? 'The sizes are the same in every tool that has this skill.' : `Only ${nameOf(skill.tools[0]!)} has this skill.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <table className="w-full text-sm tabular-nums">
              <thead className="text-xs text-muted-foreground"><tr>
                <th scope="col" className="py-1 text-left font-medium">AI tool</th>
                <th scope="col" className="py-1 text-right font-medium">Index tokens</th>
                <th scope="col" className="py-1 text-right font-medium">Full file tokens</th>
              </tr></thead>
              <tbody>{skill.tools.flatMap((id) => skill.files[id]!.map((file, index) => (
                <tr key={`${id}-${index}`} className="border-t border-border/60">
                  <th scope="row" className="py-2 text-left font-medium">{nameOf(id)}<Sub>{SOURCES[file.source]}{file.plugin && `: ${file.plugin}`}</Sub></th>
                  <td className="py-2 text-right align-top">{about(file.indexTokens)}</td>
                  <td className="py-2 text-right align-top">{about(file.fullTokens)}</td>
                </tr>
              )))}</tbody>
            </table>
          </DialogPanel>
        </DialogPopup>
      )}
    </Dialog>
  );
}

/** Which tool has which skill in every workspace, and what it takes. A tool the app cannot read says "Not reported". */
export function SkillsTab({ rows, report }: { rows: readonly ToolRow[]; report: GlobalSkillsReport }) {
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [search, setSearch] = useState('');
  const [measure, setMeasure] = useState<Measure>('indexTokens');
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<string>();
  const [open, setOpen] = useState(false);

  const all = coverage(report.skills);
  const readable = rows.filter((row) => row.skills).length;
  const words = search.trim().toLowerCase();
  const found = all.filter((skill) => matches(skill, filter, readable) && skill.name.toLowerCase().includes(words));
  // A search or a filter opens the groups: what it found would be hidden otherwise.
  const narrowed = Boolean(words) || filter !== 'all';
  const groupKey = (key: string) => `${narrowed ? 'found' : 'all'}-${key}`;
  const toggle = (key: string) => setToggled((old) => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const most = Math.max(1, ...all.flatMap((skill) => Object.values(skill.files).map((files) => skillTokens(files, measure))));
  const cell = 'px-3 py-2 text-right tabular-nums last:pr-4';
  const total = (title: string, detail: string | null, value: (skills: GlobalSkill[]) => string) => (
    <tr className="border-b border-border/60">
      <th scope="row" className="py-2 pl-4 pr-3 text-left font-medium">{title}{detail && <Sub>{detail}</Sub>}</th>
      {rows.map((row) => <td key={row.id} className={cn(cell, 'align-top font-medium')}>{row.skills ? value(row.skills) : <Muted>{NOT_REPORTED}</Muted>}</td>)}
    </tr>
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Skills that an AI tool has in every workspace. Skills of a single workspace are not here.{report.library > 0 && ` ContextSpace’s own library has ${report.library} more that you can give to a workspace.`}
      </p>
      <div role="group" aria-label="Filter skills" className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border sm:grid-cols-5">
        {FILTERS.map(([key, name]) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
            className={cn('p-3 text-left outline-none max-sm:last:col-span-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', filter === key ? 'bg-accent' : 'bg-card hover:bg-accent/50')}>
            <span className="block text-xl font-semibold tabular-nums">{all.filter((skill) => matches(skill, key, readable)).length}</span>
            <span className="text-xs text-muted-foreground">{name}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input type="search" aria-label="Search global skills" placeholder="Search global skills" value={search} onChange={(event) => setSearch(event.target.value)} className="w-full sm:w-64" />
        <Choice label="Size to show" value={measure} onChange={setMeasure} options={[['indexTokens', 'Index tokens'], ['fullTokens', 'Full file tokens']]} />
        <p role="status" className="text-xs text-muted-foreground">{found.length} of {all.length} skills</p>
      </div>
      <div role="region" aria-label="Global skills" tabIndex={0} className="overflow-x-auto rounded-card border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="border-b border-border text-xs text-muted-foreground"><tr>
            <th scope="col" className="py-2 pl-4 pr-3 text-left font-medium">Skill</th>
            {rows.map((row) => <th key={row.id} scope="col" className={cn(cell, 'font-medium')}>{row.name}</th>)}
          </tr></thead>
          <tbody>
            {total('Global skills', null, (skills) => skills.length.toLocaleString())}
            {total('Index tokens', 'Names and descriptions', (skills) => about(skillTokens(skills, 'indexTokens')))}
            {total('Full file tokens', 'If every skill were opened', (skills) => about(skillTokens(skills, 'fullTokens')))}
          </tbody>
          {skillGroups(found, rows).map((group) => {
            const key = groupKey(group.key);
            const isOpen = narrowed !== toggled.has(key);
            return (
              <tbody key={group.key}>
                <tr className="border-b border-border/60 bg-muted/40">
                  <th scope="rowgroup" className="py-2 pl-4 pr-3 text-left font-medium">
                    <button type="button" aria-expanded={isOpen} onClick={() => toggle(key)} className="inline-flex items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform', isOpen && 'rotate-90')} />{group.title} ({group.skills.length})
                    </button>
                  </th>
                  {rows.map((row) => {
                    const files = group.skills.flatMap((skill) => skill.files[row.id] ?? []);
                    return <td key={row.id} className={cn(cell, 'text-muted-foreground')}>{files.length ? about(skillTokens(files, measure)) : row.skills ? '–' : NOT_REPORTED}</td>;
                  })}
                </tr>
                {isOpen && group.skills.map((skill) => (
                  <tr key={skill.name} className="border-b border-border/60">
                    <th scope="row" className="py-2 pl-9 pr-3 text-left font-normal">
                      <button type="button" onClick={() => { setPicked(skill.name); setOpen(true); }}
                        className="break-words rounded-sm text-left underline decoration-border underline-offset-4 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring">{skill.name}</button>
                      {skill.differs && <span className="ml-2 whitespace-nowrap text-xs text-muted-foreground">Sizes differ</span>}
                    </th>
                    {rows.map((row) => {
                      const files = skill.files[row.id];
                      if (!files) return <td key={row.id} className={cn(cell, 'text-muted-foreground')}>{row.skills ? <><span aria-hidden="true">–</span><span className="sr-only">Not there</span></> : NOT_REPORTED}</td>;
                      const size = skillTokens(files, measure);
                      return (
                        <td key={row.id} className={cn(cell, 'align-top')} style={{ backgroundColor: `color-mix(in srgb, var(--primary) ${Math.round(4 + 20 * Math.sqrt(size / most))}%, transparent)` }}>
                          {about(size)}{files.length > 1 && <Sub>{files.length} files</Sub>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
        {!found.length && (
          <p className="flex flex-wrap items-center gap-2 p-4 text-sm text-muted-foreground">
            No skill matches. <Button size="sm" variant="outline" onClick={() => { setSearch(''); setFilter('all'); }}>Show all</Button>
          </p>
        )}
      </div>
      <details className="text-sm text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded-sm hover:text-foreground">How skills are counted</summary>
        <div className="mt-2 max-w-[72ch] space-y-2">
          <p>The boxes at the top count each name once. The “Global skills” row counts files, so a tool with two files of one name counts two.</p>
          <p>Token numbers are estimates: a token is about four bytes. Index tokens are the name and the description. Full file tokens are the whole SKILL.md with its name and description, so do not add the two together.</p>
          <p>Plugins count when the tool’s own files say they are installed and on. A tool may still leave some skills out of a session.</p>
        </div>
      </details>
      <SkillDetails skill={all.find((skill) => skill.name === picked)} tools={rows} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
