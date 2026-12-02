import { plainText } from '../../lib/plainText.js';

export interface EvidenceRecord {
  role: string;
  actor?: string;
  detail?: string;
  reviewRound?: string;
  links?: string[];
}

// These headings and role labels are used by the evidence summaries. A mention of a build or
// review in the plan, example code, or a description of the feature carries no attribution.
const HISTORY = /^(?:Build, review and fix history|How it was built and checked|How it was checked)$/i;
const GATES = /^Gates(?: on the committed tree)?$/i;
const ROLE = /^(Build|Built by|Review(?: round)? (\d+)(?: \(final\))?|Fix (\d+))(?:, (.+))?$/i;
const VERDICT = /^(CHANGES REQUESTED|ACCEPTED|BLOCKED)\b/i;
const UNKNOWN_ACTOR = /^(?:Unknown|TBD|N\/A|None|Accepted|Blocked|Changes Requested)$/i;
const NAMED_ACTOR = /^(?:fresh )?(?:[A-Z][\w.-]*(?:\s+(?:(?:[A-Z0-9][\w.-]*|xhigh|high|medium|low|and|the)))*)$/;
const LINK = /(?<!!)\[[^\]]+\]\(([^\s()]+)\)/g;

function actorName(text: string): string | undefined {
  const name = plainText(text.trim().replace(/\s*\([^()]*\)$/, ''));
  return NAMED_ACTOR.test(name) && !UNKNOWN_ACTOR.test(name) ? name.replace(/^fresh /, '') : undefined;
}

function readRole(label: string, body: string): EvidenceRecord[] {
  const declared = ROLE.exec(label);
  if (!declared) return [];
  const [, role = '', reviewRound, fixRound, byline] = declared;
  const links = Array.from(body.matchAll(LINK), (match) => match[1]!);
  const statement = plainText(body);
  // A name in a field ends at the colon or period before its explanation. Decimal model
  // versions and the initial "fresh" in the actual evidence back matter belong to the name.
  const boundary = /:\s+|\.\s+|\.$/.exec(statement);
  const first = boundary ? statement.slice(0, boundary.index) : statement;
  const rest = boundary ? statement.slice(boundary.index + boundary[0].length) : '';
  const explicitActor = /^(?:an? )?((?:fresh )?[A-Z][^:]+?) (?:reviewed|did|fixed|addressed)\b/.exec(first)?.[1];
  const actor = actorName(byline ?? explicitActor ?? first);
  if (reviewRound) {
    const verdictText = byline || VERDICT.test(statement) ? statement : rest;
    const verdict = VERDICT.exec(verdictText);
    const outcome = verdict?.[0].toLowerCase();
    const findings = verdict && /^(?:[.,]\s*|\s+)(\d[\d,]* findings?)\b/i.exec(verdictText.slice(verdict[0].length))?.[1];
    const detail = [outcome && outcome[0]!.toUpperCase() + outcome.slice(1), findings].filter(Boolean).join(' · ');
    const fixed = /(?:^|\. )Fixed in fix round (\d+)\b/.exec(statement)?.[1];
    return [
      { role: `Review ${reviewRound}`, actor, detail: detail || undefined, reviewRound, links },
      ...(fixed ? [{ role: `Fix ${fixed}` }] : []),
    ];
  }
  if (fixRound) return [{ role: `Fix ${fixRound}`, actor, links }];
  if (/^(?:Build|Built by)$/i.test(role) && actor) return [{ role: 'Build', actor, links }];
  return [];
}

function readCheck(label: string, body: string): EvidenceRecord | undefined {
  const links = Array.from(body.matchAll(LINK), (match) => match[1]!);
  if (/^Coordinator look on the real app$/i.test(label)) return { role: 'Real-app check', actor: 'Coordinator', links };
  const fullBoard = /^Full Board run(?: on the committed tree)?$/i.test(label);
  if (fullBoard || /^npm test$/i.test(label)) {
    const result = /^(?:\([^()]*\):\s*)?(\d[\d,]* passed(?:, \d[\d,]* skipped)?(?:, \d[\d,]* failed)?|passed)\b/i.exec(plainText(body))?.[1];
    if (result) return { role: fullBoard ? 'Full Board run' : 'npm test', detail: result, links };
  }
}

/** Read the explicit list fields in the established DC2 and AS2 Markdown summaries. */
export function readStoryEvidence(markdown: string): EvidenceRecord[] {
  const records = new Map<string, EvidenceRecord>();
  const add = (record: EvidenceRecord) => {
    const earlier = records.get(record.role);
    records.set(record.role, {
      ...record, actor: record.actor ?? earlier?.actor, detail: record.detail ?? earlier?.detail,
      links: record.links?.length ? record.links : earlier?.links,
    });
  };
  let section = '';
  let afterTitle = false;
  let fence: string | undefined;
  let comment = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (comment) {
      if (line.includes('-->')) comment = false;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (/^\s*<!--/.test(line)) {
      comment = !line.includes('-->');
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*(?:\s+#+)?$/.exec(line);
    if (heading) {
      if (heading[1]!.length <= 2) {
        afterTitle = section === '' && heading[1] === '#';
        section = heading[2]!;
      }
      continue;
    }
    if (section === 'Pictures' && /^In `[\w/-]+\/`, from a scratch copy of the real plan, reached through Board\b/.test(line)) {
      add({ role: 'Real-app check' });
    }
    if (!afterTitle && !HISTORY.test(section) && !GATES.test(section)) continue;
    const gate = GATES.test(section) && /^ {2,3}[-*+] (full Board run|npm test)\s*(.*)$/i.exec(line);
    if (gate) {
      const check = readCheck(gate[1]!, gate[2]!);
      if (check) add(check);
    }
    const field = /^(?:[-*+] |\d+[.)] )\*\*(.+?)\*\*\s*(:?)\s*(.*)$/.exec(line);
    if (!field) continue;
    const label = plainText(field[1]!);
    const body = field[3]!;
    const roleField = field[1]!.endsWith(':') || field[2] === ':';
    if (roleField && (HISTORY.test(section) || (afterTitle && /^Built by$/i.test(label)))) {
      for (const record of readRole(label, body)) add(record);
    }
    const check = !afterTitle ? readCheck(label, body) : undefined;
    if (check) add(check);
  }
  return [...records.values()];
}
