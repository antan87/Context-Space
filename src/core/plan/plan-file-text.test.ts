import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { registerPlanCommand } from '../../commands/plan-cli.js';
import { PLAN_OP_SHAPES, renderPlanFileInstructions } from './plan-file-text.js';
import { MARKS_HELP, OP_FIELDS } from '../workspace-db/index.js';

/** What `ctxspace plan apply --help` prints. */
function applyHelp(): string {
  const program = new Command();
  registerPlanCommand(program, () => undefined);
  let help = '';
  const plan = program.commands.find((command) => command.name() === 'plan')!;
  plan.commands.find((command) => command.name() === 'apply')!.configureOutput({ writeOut: (text) => { help += text; } }).outputHelp();
  return help;
}

describe('renderPlanFileInstructions Plan-Step line', () => {
  it('tells AIs on the database to add the trailer', () => {
    const text = renderPlanFileInstructions(true);
    expect(text).toContain('Add `Plan-Step: <id>` to the trailer lines of a commit for that item.');
    expect(text).not.toContain('`ctxspace plan now` shows');
  });

  it('leaves the text for workspaces still on files alone', () => {
    expect(renderPlanFileInstructions()).not.toContain('Plan-Step');
  });
});

describe('what an AI says about a change', () => {
  it('is one line in the text every session loads, with fields that exist, and in full in the help', () => {
    const line = renderPlanFileInstructions(true).split('\n').filter((l) => l.includes('left their plan'));
    expect(line).toHaveLength(1);
    expect([...line[0]!.matchAll(/`(\w+)`/g)].map((m) => m[1]!)).toEqual(['why', 'chose', 'notTried']);
    for (const op of ['remove', 'reword', 'move']) expect(OP_FIELDS[op]).toContain('why');
    for (const field of ['chose', 'notTried']) expect(OP_FIELDS.tick).toContain(field);
    expect(renderPlanFileInstructions()).not.toContain('notTried');
    expect(applyHelp()).toContain(MARKS_HELP);
  });
});

describe('the common changes to a plan', () => {
  it('are not in the text every session loads, which says where they are', () => {
    const text = renderPlanFileInstructions(true);
    expect(text).toContain('`ctxspace plan apply --help` shows how to write each change');
    expect(text).not.toContain('{"op":');
  });

  it('are printed by the help of the command that takes them', () => {
    const help = applyHelp();
    for (const shape of PLAN_OP_SHAPES) expect(help).toContain(shape);
    expect(help).toContain('If a change is refused, read the item again');
  });

  it('leaves the text for workspaces still on files alone', () => {
    expect(renderPlanFileInstructions()).not.toContain('apply --help');
  });
});
