import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { registerPlanCommand } from '../../commands/plan-cli.js';
import { PLAN_OP_SHAPES, renderPlanFileInstructions } from './plan-file-text.js';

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

describe('the common changes to a plan', () => {
  it('are not in the text every session loads, which says where they are', () => {
    const text = renderPlanFileInstructions(true);
    expect(text).toContain('`ctxspace plan apply --help` shows how to write each change');
    expect(text).not.toContain('{"op":');
  });

  it('are printed by the help of the command that takes them', () => {
    const program = new Command();
    registerPlanCommand(program, () => undefined);
    let help = '';
    const plan = program.commands.find((command) => command.name() === 'plan')!;
    plan.commands.find((command) => command.name() === 'apply')!.configureOutput({ writeOut: (text) => { help += text; } }).outputHelp();
    for (const shape of PLAN_OP_SHAPES) expect(help).toContain(shape);
    expect(help).toContain('If a change is refused, read the item again');
  });

  it('leaves the text for workspaces still on files alone', () => {
    expect(renderPlanFileInstructions()).not.toContain('apply --help');
  });
});
