import * as acp from '@agentclientprotocol/sdk';
import { Readable, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';

const SESSION_ID = '123e4567-e89b-12d3-a456-426614174000';
const fixtureIndex = process.argv.indexOf('--conversation-fixture');
const agent = fixtureIndex >= 0 ? process.argv[fixtureIndex + 1] : null;
let model = 'default';
let cancelled = false;
const configOptions = () => [{
  id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: model,
  options: [
    { value: 'default', name: agent === 'claude' ? 'Opus 5.5' : 'GPT-6.2 Sol' },
    { value: 'fast', name: agent === 'claude' ? 'Sonnet 5.5' : 'GPT-6.2 Swift' },
  ],
}];
const update = (client, payload) => client.notify(acp.methods.client.session.update, {
  sessionId: SESSION_ID, update: payload,
});
const reply = (client, text) => update(client, {
  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
});
const stream = acp.ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);

const app = acp.agent({ name: 'NexusFlow ACP test harness' })
  .onRequest(acp.methods.agent.initialize, ({ params }) => ({
    protocolVersion: params.protocolVersion,
    agentCapabilities: { loadSession: true },
  }))
  .onRequest(acp.methods.agent.session.new, async ({ client }) => {
    if (!agent) return { sessionId: SESSION_ID };
    const skill = {
      name: agent === 'codex' ? '$grill-me' : 'grill-me',
      description: agent === 'codex' ? 'Interview the user about a design.' : 'Interview the user about a design. (user)',
    };
    await update(client, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [skill, skill, { name: 'grill-me', description: 'Agent interview command' },
        { name: 'tools:format', description: 'Format a document' }],
    });
    return { sessionId: SESSION_ID, configOptions: configOptions() };
  })
  .onRequest(acp.methods.agent.session.setConfigOption, ({ params }) => {
    model = params.value;
    return { configOptions: configOptions() };
  })
  .onRequest(acp.methods.agent.session.load, () => ({}))
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    if (agent) {
      cancelled = false;
      const prompt = params.prompt[0]?.text;
      await reply(client, 'I found where the draft is saved.');
      await update(client, {
        sessionUpdate: 'tool_call', toolCallId: 'draft', title: 'Read the draft store',
        kind: 'read', status: 'in_progress', locations: [{ path: 'src/chat/draft.ts' }],
      });
      await update(client, { sessionUpdate: 'usage_update', used: 1432, size: 10000 });
      if (prompt === 'End the conversation') {
        await wait(250);
        process.exit(1);
      }
      if (prompt === 'Wait here') {
        while (!cancelled) await wait(25);
        return { stopReason: 'cancelled' };
      }
      await wait(750);
      if (cancelled) return { stopReason: 'cancelled' };
      await update(client, { sessionUpdate: 'tool_call_update', toolCallId: 'draft', status: 'completed' });
      await reply(client, model === 'fast'
        ? 'The draft stays with the conversation. I used the selected model.'
        : 'The draft stays with the conversation.');
      return { stopReason: 'end_turn' };
    }
    const text = params.prompt[0]?.text === 'argv'
      ? JSON.stringify(process.argv.slice(2))
      : 'real ACP response';
    await client.notify(acp.methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    });
    return { stopReason: 'end_turn' };
  })
  .onNotification(acp.methods.agent.session.cancel, () => {
    if (!process.argv.includes('--ignore-cancel')) cancelled = true;
  });

const connection = app.connect(stream);
await connection.closed;
