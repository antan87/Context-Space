import * as acp from '@agentclientprotocol/sdk/unstable';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';

if (process.argv.includes('usage') && process.argv.includes('--json')) {
  if (process.argv.includes('--no-usage')) {
    process.stderr.write("Unknown command 'usage'\n");
    process.exit(1);
  }
  if (process.argv.includes('--signed-out')) {
    process.stderr.write('Authentication required\n');
    process.exit(1);
  }
  const reached = process.argv.includes('--usage-reached');
  process.stdout.write(JSON.stringify({
    conversation_id: '',
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.79,
                reset_time: new Date(Date.now() + 3 * 86_400_000).toISOString(),
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: reached ? 0 : 0.88,
                reset_time: new Date(Date.now() + 7_200_000).toISOString(),
              },
            ],
          },
        ],
      },
    },
  }) + '\n');
  process.exit(0);
}

// Several conversations at once need a session each, as real agents give them.
const SESSION_ID = process.argv.includes('--own-session') ? globalThis.crypto.randomUUID() : '123e4567-e89b-12d3-a456-426614174000';
/** Past sessions the fake can load: one replays a short history, the others fail the way real agents do. */
export const PAST_SESSION = '5e55a0e0-0000-4000-8000-000000000001';
const BROKEN_SESSION = '5e55a0e0-0000-4000-8000-000000000002';
const LOCKED_SESSION = '5e55a0e0-0000-4000-8000-000000000003';
const PAST_SUBAGENT_SESSION = '5e55a0e0-0000-4000-8000-000000000004';
/** A small blue PNG. */
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAPAAAACMCAIAAADN17N/AAABK0lEQVR42u3SQQ0AIAwAsX0ximHeszALQwEGRpMquFxkNYwREmBoMDQYGgyNocHQYGgwNBgaQ4OhwdBgaDA0hgZDg6HB0GBoDA2GBkODocHQGBoMDYYGQ4OhMTQYGgwNhgZDY2gwNBgaDI2hYc7Qax8Yw9AYGgwNhgZDY2gwNBgaDA2GxtBgaDA0GBoMjaHB0GBoMDQYGkODocHQYGgwNIYGQ4OhwdBgaAwNhgZDg6HB0BgaDA2GBkNjaBUwNBgaDA2GxtBgaDA0GBoMjaHB0GBoMDQYGkODocHQYGh4DJ3VMIahMTQYGgwNhsbQYGgwNBgaDI2hwdBgaDA0GBpDg6HB0GBoMDSGBkODocHQYGgMDYYGQ4OhwdAYGgwNhgZDg6ExNBgaDA2G5nMXG/dueGN4uh8AAAAASUVORK5CYII=';
let activeSession = SESSION_ID;
let negotiatedClientCapabilities = null;
const profileIndex = process.argv.indexOf('--profile');
const profile = profileIndex < 0 ? null : JSON.parse(readFileSync(process.argv[profileIndex + 1], 'utf8'));
let currentModeId = profile?.modes[0].id;
const modes = () => profile && !process.argv.includes('--no-modes')
  ? { currentModeId, availableModes: profile.modes }
  : undefined;
let sessionDelivery;
let model = profile?.initialModel ?? 'default';
let cancelled = false;
let nextModelChange;
let releaseModelAcknowledgement;
let effort = profile?.effort?.initialValue;
// Effort is a thought_level choice, as all three agents report it; a model named noEffortModel offers none.
const configOptions = (currentValue = model) => [{
  id: 'model', category: 'model', type: 'select', name: 'Model', currentValue,
  options: profile.modelOptions,
}, ...(profile.effort && currentValue !== profile.effort.noEffortModel ? [{
  id: profile.effort.id, category: 'thought_level', type: 'select', name: 'Effort', currentValue: effort,
  options: profile.effort.options,
}] : [])];
const update = (client, payload) => client.notify(acp.methods.client.session.update, {
  sessionId: activeSession, update: payload,
});
const reply = (client, text) => update(client, {
  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
});
const stream = acp.ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);

// Codex's shape, as codex-acp 2.16 answers quota/status: percentages and ISO times, asked for on the connection.
let quotaUsed = 12;
const codexQuota = () => ({ pools: [
  { poolId: 'codex', state: quotaUsed >= 100 ? 'exhausted' : 'available', meters: [
    { meterId: 'primary', usedPercent: quotaUsed, window: 'PT5H', label: '5h limit', resetsAt: new Date(Date.now() + 7_200_000).toISOString(), ...(quotaUsed >= 100 ? { status: 'exceeded' } : {}) },
    { meterId: 'secondary', usedPercent: 21, window: 'P7D', label: 'Weekly limit', resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
  ] },
  { poolId: 'credits', label: 'Credits', state: 'exhausted', meters: [{ meterId: 'balance', unit: 'credits', remaining: 0, status: 'exceeded' }] },
] });

const app = acp.agent({ name: 'NexusFlow ACP test harness' })
  .onRequest(acp.methods.agent.initialize, ({ params }) => {
    negotiatedClientCapabilities = params.clientCapabilities ?? null;
    return {
      protocolVersion: params.protocolVersion,
      agentCapabilities: { loadSession: !process.argv.includes('--no-load'), promptCapabilities: { image: !process.argv.includes('--no-pictures') }, ...(profile?.reportsQuota ? { quota: {} } : {}) },
    };
  })
  .onRequest(acp.methods.agent.quota.status, () => codexQuota())
  .onRequest(acp.methods.agent.session.load, async ({ client, params }) => {
    if (process.argv.includes('--session-missing')) throw new acp.RequestError(-32002, 'Session not found');
    if (params.sessionId === BROKEN_SESSION) throw new acp.RequestError(-32603, 'trajectory not found');
    if (params.sessionId === LOCKED_SESSION) throw new acp.RequestError(-32603, 'thread_active_writer: thread is open in another process');
    activeSession = params.sessionId;
    sessionDelivery = { operation: 'load', ...params };
    if (params.sessionId === PAST_SUBAGENT_SESSION) {
      await update(client, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Replayed parent task.' } });
      await update(client, {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-replayed-1',
        title: 'Replayed helper',
        state: { state: 'running' },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId: 'sub-replayed-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'sub-replayed-tool',
          title: 'Read src/secret.ts',
          kind: 'read',
          status: 'completed',
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId: 'sub-replayed-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Child replay output.' } },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId: 'sub-replayed-1',
        update: { sessionUpdate: 'usage_update', used: 88_888, size: 100_000 },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId: 'sub-replayed-1',
        update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'replayed-child-cmd', description: 'Nope' }] },
      });
      await update(client, {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-replayed-1',
        state: { state: 'idle' },
      });
      await update(client, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Parent replay done.' } });
      return profile ? { configOptions: configOptions(), modes: modes() } : {};
    }
    // Only the past session has a history to replay; any other load answers the way it always did.
    if (params.sessionId !== PAST_SESSION) return profile ? { modes: modes() } : {};
    await update(client, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Where is the CSV export?' } });
    // The app's note travels with the message and comes back in the replay; the conversation must not show it.
    // It may arrive in pieces: no piece of it shows while the rest is on its way.
    await update(client, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '\n\n<contextspace-note source="contextspace-app">\n- [s1] Ke' } });
    await update(client, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'ep drafts?\n</contextspace-note>' } });
    await update(client, { sessionUpdate: 'tool_call', toolCallId: 'past-read', title: 'Read src/export.ts', kind: 'read', status: 'completed' });
    await update(client, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It is in src/export.ts.' } });
    if (!profile) return {};
    await update(client, { sessionUpdate: 'available_commands_update', availableCommands: profile.commands });
    return { configOptions: configOptions(), modes: modes() };
  })
  .onRequest(acp.methods.agent.session.new, async ({ client, params }) => {
    activeSession = SESSION_ID;
    if (process.argv.includes('--signed-out')) throw new acp.RequestError(-32000, 'Authentication required');
    if (!profile) return { sessionId: SESSION_ID };
    sessionDelivery = { operation: 'new', ...params };
    await update(client, {
      sessionUpdate: 'available_commands_update',
      availableCommands: profile.commands,
    });
    if (process.argv.includes('--report-alternate-mode-on-start')) {
      await update(client, { sessionUpdate: 'current_mode_update', currentModeId: profile.alternateModeId });
      const response = { sessionId: SESSION_ID, configOptions: configOptions(), modes: modes() };
      currentModeId = profile.alternateModeId;
      return response;
    }
    return { sessionId: SESSION_ID, configOptions: configOptions(), modes: modes() };
  })
  .onRequest(acp.methods.agent.session.setMode, ({ params }) => {
    const outcome = nextModelChange;
    if (outcome === 'reject') nextModelChange = undefined;
    if (outcome === 'reject' || params.sessionId !== activeSession || !profile?.modes.some(({ id }) => id === params.modeId)) {
      throw acp.RequestError.invalidParams();
    }
    currentModeId = params.modeId;
    return {};
  })
  .onRequest(acp.methods.agent.session.setConfigOption, async ({ params, client }) => {
    const outcome = nextModelChange;
    nextModelChange = undefined;
    if (params.configId === profile?.effort?.id) {
      if (outcome === 'reject') throw acp.RequestError.invalidParams();
      if (outcome === 'timeout') return new Promise(() => {});
      effort = params.value;
      return { configOptions: configOptions() };
    }
    if (outcome === 'reject' || outcome === 'reject-after-acknowledgement') {
      await update(client, { sessionUpdate: 'config_option_update', configOptions: configOptions(params.value) });
      if (outcome === 'reject-after-acknowledgement') {
        releaseModelAcknowledgement();
        releaseModelAcknowledgement = undefined;
        // Queue the original successful response before rejecting the retry.
        await wait(0);
      } else {
        await wait(500);
      }
      throw acp.RequestError.invalidParams();
    }
    if (outcome === 'timeout') return new Promise(() => {});
    if (outcome === 'keep') return { configOptions: configOptions() };
    model = params.value;
    const acknowledgement = { configOptions: configOptions() };
    if (outcome === 'late') {
      await new Promise((resolve) => { releaseModelAcknowledgement = resolve; });
    }
    return acknowledgement;
  })
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    if (profile) {
      cancelled = false;
      const prompt = params.prompt[0]?.text;
      if (prompt?.startsWith('Show the notes') || prompt === '/notes') {
        const notes = params.prompt.slice(1).map((block) => block.text ?? '');
        await reply(client, notes.length ? `Notes: ${notes.join(' | ')}` : 'No notes.');
        return { stopReason: 'end_turn' };
      }
      // What arrived, block by block, so a test sees the pictures and the file note the person never typed.
      if (prompt?.includes('Describe the files') || prompt?.startsWith('<contextspace-files')) {
        await reply(client, params.prompt.map((block) => block.type === 'image'
          ? `[${block.mimeType} ${Buffer.from(block.data, 'base64').length} bytes]` : block.text).join('\n'));
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Write a report') {
        writeFileSync('report.html', '<h1>Quarterly report</h1>');
        writeFileSync('chart.png', Buffer.from(PICTURE, 'base64'));
        writeFileSync('notes.png', Buffer.from(PICTURE, 'base64'));
        await update(client, {
          sessionUpdate: 'tool_call', toolCallId: 'write', title: 'Write the report', kind: 'edit', status: 'completed',
          locations: [{ path: resolve('report.html') }, { path: resolve('chart.png') }, { path: resolve('build.ts') }],
        });
        await reply(client, 'See [the report](report.html).\n\n![Notes](notes.png)\n\n![Gone](gone.png)\n\n![Tracker](https://example.com/t.png)');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Write pages that try to leave') {
        writeFileSync('curious.html', `<h1>Curious page</h1><ul></ul><script>
          const say = (text) => { document.querySelector('ul').innerHTML += '<li>' + text + '</li>'; };
          fetch('report.html').then(() => say('read a file'), () => say('no file'));
          fetch('https://outside.example/send').then(() => say('sent'), () => say('not sent'));
          const picture = new Image(); picture.onload = () => say('picture came'); picture.onerror = () => say('no picture');
          picture.src = 'https://outside.example/picture.png';
          const own = new Image(); own.onload = () => say('own picture'); own.onerror = () => say('own picture missing');
          own.src = 'own.png';
          const app = new Image(); app.onload = () => say('app picture came'); app.onerror = () => say('no app picture');
          app.src = '/app_logo.png';
          try { say('app: ' + top.document.title); } catch { say('no app'); }
          say(window.open('https://outside.example/window') ? 'window' : 'no window');
        </script>`);
        writeFileSync('own.png', Buffer.from(PICTURE, 'base64'));
        writeFileSync('leaving.html', '<h1>Leaving page</h1><script>location.href = "https://outside.example/leave";</script>');
        await update(client, {
          sessionUpdate: 'tool_call', toolCallId: 'leave', title: 'Write two pages', kind: 'edit', status: 'completed',
          locations: [{ path: resolve('curious.html') }, { path: resolve('leaving.html') }],
        });
        await reply(client, 'Two pages are ready.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Send a picture') {
        const picture = { type: 'image', mimeType: 'image/png', data: PICTURE };
        await reply(client, 'Here it is:');
        await update(client, { sessionUpdate: 'agent_message_chunk', content: picture });
        await reply(client, 'That was the picture.');
        await update(client, { sessionUpdate: 'tool_call', toolCallId: 'draw', title: 'Generate image', kind: 'other', status: 'in_progress' });
        await update(client, { sessionUpdate: 'tool_call_update', toolCallId: 'draw', status: 'completed', content: [{ type: 'content', content: picture }] });
        return { stopReason: 'end_turn' };
      }
      if (profile.quotaReply && (prompt === 'Report quota' || prompt === 'Discuss quota')) {
        await reply(client, profile.quotaReply.slice(0, 11));
        await wait(100);
        await reply(client, profile.quotaReply.slice(11));
        if (prompt === 'Discuss quota') await reply(client, ' is a message the CLI can return.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Report session delivery') {
        await reply(client, JSON.stringify({
          ...sessionDelivery,
          pid: process.pid,
          harness: process.env.CTXSPACE_HARNESS,
          role: process.env.CTXSPACE_MCP_ROLE_CEILING,
          codexConfig: process.env.CODEX_CONFIG,
        }));
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Report Auto mode' || prompt === 'Report an unlisted mode') {
        currentModeId = prompt === 'Report Auto mode' ? profile.alternateModeId : 'unlisted';
        await update(client, { sessionUpdate: 'current_mode_update', currentModeId });
        await reply(client, 'Mode update sent.');
        return { stopReason: 'end_turn' };
      }
      const hasSubagentsCap = () =>
        typeof negotiatedClientCapabilities?.subagents === 'object'
        && negotiatedClientCapabilities.subagents !== null
        && !Array.isArray(negotiatedClientCapabilities.subagents);
      if (prompt === 'Run subagents') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        const childSessionId = 'sub-1';
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          title: 'Audit auth middleware',
          description: 'Inspect token verification and expiry.',
          state: { state: 'running' },
        });
        await update(client, {
          sessionUpdate: 'session_message',
          messageId: 'msg-out-1',
          senderSessionId: activeSession,
          recipientSessionId: childSessionId,
          content: [{ type: 'text', text: 'Check token expiry edge cases in src/auth.ts.' }],
        });
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: {
            sessionUpdate: 'session_message',
            messageId: 'msg-in-1',
            senderSessionId: activeSession,
            recipientSessionId: childSessionId,
            senderMessageId: 'msg-out-1',
            content: [{ type: 'text', text: 'Check token expiry edge cases in src/auth.ts.' }],
          },
        });
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'sub-read-1',
            title: 'Read src/auth.ts',
            kind: 'read',
            status: 'completed',
            locations: [{ path: 'src/auth.ts' }],
          },
        });
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Auth middleware checks token expiry cleanly.' },
          },
        });
        // These must stay isolated and never overwrite parent memory or commands.
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: { sessionUpdate: 'usage_update', used: 99_999, size: 100_000 },
        });
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'child-only', description: 'Must not leak' }] },
        });
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          state: { state: 'idle' },
        });
        await reply(client, 'Subagent audit finished.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Ask three helpers') {
        // One is done, one fails, and one asks the person something and then works until the turn is stopped.
        const helper = (sessionId, fields) => update(client, { sessionUpdate: 'subagent_update', sessionId, ...fields });
        const child = (sessionId, fields) => client.notify(acp.methods.client.session.update, { sessionId, update: fields });
        const step = (sessionId, toolCallId, fields) => child(sessionId, { sessionUpdate: 'tool_call', toolCallId, status: 'completed', ...fields });
        const start = async (sessionId, title, description, model, task) => {
          await helper(sessionId, { title, description, state: { state: 'running' } });
          await child(sessionId, { sessionUpdate: 'session_message', messageId: `${sessionId}-task`, senderSessionId: activeSession, recipientSessionId: sessionId, content: [{ type: 'text', text: task }] });
          await child(sessionId, { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: model.toLowerCase(), options: [{ value: model.toLowerCase(), name: model }] }] });
        };
        await update(client, { sessionUpdate: 'tool_call', toolCallId: 'find-check', kind: 'search', title: 'Search for verifyToken', status: 'completed' });
        await update(client, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Three helpers look at the parts at the same time.' } });
        await start('sub-ends', 'Look up how sessions end', 'Explore', 'Haiku 5.5', 'Find out when a session ends. Change nothing.');
        await start('sub-expiry', 'Check token expiry', 'general-purpose', 'Sonnet 5.6', 'Check that an expired token is refused everywhere, also when a clock is a little off.\n\nChange nothing, and say what you find.');
        await start('sub-other', 'Look for other ways in', 'Explore', 'Haiku 5.5', 'Look for a way in that needs no token.');
        await step('sub-ends', 'ends-read', { kind: 'read', title: 'Read src/auth/session.ts', locations: [{ path: 'src/auth/session.ts' }] });
        await child('sub-ends', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thirty days, it seems.' } });
        await child('sub-ends', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '**Sessions end after 30 days.**\n\nNothing ends them earlier: `endSession` is never called.' } });
        await helper('sub-ends', { state: { state: 'idle', stopReason: 'end_turn' } });
        await step('sub-other', 'other-search', { kind: 'search', title: 'Search for skipAuth' });
        await helper('sub-other', { state: { state: 'idle', stopReason: 'error', error: { code: -32603, message: 'the account reached its limit' } } });
        await step('sub-expiry', 'expiry-read', { kind: 'read', title: 'Read src/auth/token.ts', locations: [{ path: 'src/auth/token.ts' }] });
        await step('sub-expiry', 'expiry-test', { kind: 'execute', title: 'cd app && npx vitest run src/auth', status: 'pending', rawInput: { command: 'cd app && npx vitest run src/auth', description: 'Run the sign-in tests' } });
        await client.request(acp.methods.client.session.requestPermission, {
          sessionId: 'sub-expiry',
          toolCall: { toolCallId: 'expiry-test', kind: 'execute', title: 'Bash', rawInput: { command: 'cd app && npx vitest run src/auth' } },
          options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'deny', kind: 'reject_once', name: 'Deny' }],
        });
        for (const line of ['refuses a missing token', 'accepts a fresh token']) {
          await child('sub-expiry', { sessionUpdate: 'tool_call_update', toolCallId: 'expiry-test', _meta: { terminal_output_delta: { terminal_id: 'expiry-test', data: `✓ ${line}\n` } } });
        }
        while (!cancelled) await wait(25);
        await helper('sub-expiry', { state: { state: 'idle', stopReason: 'cancelled' } });
        return { stopReason: 'cancelled' };
      }
      if (prompt === 'Run subagent approval') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        const childSessionId = 'sub-2';
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          title: 'Run security check',
          state: { state: 'running' },
        });
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'sub-exec-1',
            title: 'Run npm audit',
            kind: 'execute',
            status: 'pending',
          },
        });
        await client.request(acp.methods.client.session.requestPermission, {
          sessionId: childSessionId,
          toolCall: { toolCallId: 'sub-exec-1', kind: 'execute', title: 'Bash', rawInput: { command: 'npm audit' } },
          options: [
            { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
          ],
        });
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          state: { state: 'idle' },
        });
        await reply(client, 'Subagent approval finished.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Run subagent patches') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        const childSessionId = 'sub-3';
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          title: 'Initial title',
          description: 'Initial description',
          state: { state: 'running' },
        });
        for (let i = 0; i < 130; i += 1) {
          await client.notify(acp.methods.client.session.update, {
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: `sub-step-${i}`,
              title: `Inspect file ${i}`,
              kind: 'read',
              status: 'completed',
            },
          });
        }
        // Create a paired message right before trimming so we verify separate ref objects survive trim.
        await update(client, {
          sessionUpdate: 'session_message',
          messageId: 'trim-out',
          recipientMessageId: 'trim-in',
          senderSessionId: activeSession,
          recipientSessionId: childSessionId,
          content: [{ type: 'text', text: 'Original trim-safe message' }],
        });
        for (let i = 0; i < 5; i += 1) {
          await client.notify(acp.methods.client.session.update, {
            sessionId: childSessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: `sub-after-${i}`,
              title: `After step ${i}`,
              kind: 'read',
              status: 'completed',
            },
          });
        }
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: {
            sessionUpdate: 'session_message',
            messageId: 'trim-in',
            senderMessageId: 'trim-out',
            senderSessionId: activeSession,
            recipientSessionId: childSessionId,
            content: [{ type: 'text', text: 'Patched trim-safe message' }],
          },
        });
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          title: null,
          description: null,
          state: { state: 'idle' },
        });
        await reply(client, 'Subagent patch test finished.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Run background subagent approval') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        const childSessionId = 'sub-bg-approval';
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          title: 'Background check',
          state: { state: 'running' },
        });
        setTimeout(async () => {
          try {
            await client.request(acp.methods.client.session.requestPermission, {
              sessionId: childSessionId,
              toolCall: { toolCallId: 'sub-bg-exec', kind: 'execute', title: 'Bash', rawInput: { command: 'npm run verify' } },
              options: [
                { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
                { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
              ],
            });
            await update(client, {
              sessionUpdate: 'subagent_update',
              sessionId: childSessionId,
              state: { state: 'idle' },
            });
          } catch {
            // Connection closed during test teardown.
          }
        }, 40);
        await reply(client, 'Parent done while helper works.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Run failed subagent') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        const childSessionId = 'sub-failed';
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          title: 'Broken helper',
          state: { state: 'running' },
        });
        // Incoming copy arrives BEFORE outgoing copy, linked via recipientMessageId on outgoing.
        await client.notify(acp.methods.client.session.update, {
          sessionId: childSessionId,
          update: {
            sessionUpdate: 'session_message',
            messageId: 'pair-in',
            senderSessionId: activeSession,
            recipientSessionId: childSessionId,
            content: [{ type: 'text', text: 'Incoming first task text' }],
          },
        });
        await update(client, {
          sessionUpdate: 'session_message',
          messageId: 'pair-out',
          recipientMessageId: 'pair-in',
          senderSessionId: activeSession,
          recipientSessionId: childSessionId,
          content: [{ type: 'text', text: 'Incoming first task text' }],
        });
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: childSessionId,
          state: { state: 'idle', stopReason: 'error', error: { code: -32603, message: 'Helper crashed cleanly' } },
        });
        await reply(client, 'Failed helper reported.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Run stuck subagent') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        await update(client, {
          sessionUpdate: 'subagent_update',
          sessionId: 'sub-stuck',
          title: 'Long scan',
          state: { state: 'running' },
        });
        await client.notify(acp.methods.client.session.update, {
          sessionId: 'sub-stuck',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'sub-stuck-tool',
            title: 'Scanning repo',
            kind: 'search',
            status: 'in_progress',
          },
        });
        await reply(client, 'Helper is still running.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Run 51 subagents') {
        if (!hasSubagentsCap()) {
          await reply(client, 'Client did not advertise subagents capability.');
          return { stopReason: 'end_turn' };
        }
        for (let i = 0; i < 51; i += 1) {
          const childSessionId = `sub-evict-${i}`;
          await update(client, {
            sessionUpdate: 'subagent_update',
            sessionId: childSessionId,
            title: `Helper ${i}`,
            state: { state: 'running' },
          });
          await update(client, {
            sessionUpdate: 'subagent_update',
            sessionId: childSessionId,
            state: { state: 'idle' },
          });
        }
        await reply(client, 'Eviction test done.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Withdraw permission') {
        const controller = new AbortController();
        let timer;
        const withdrawal = new Promise((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve();
          }, 600);
        });
        try {
          const permission = client.request(acp.methods.client.session.requestPermission, {
            sessionId: activeSession,
            toolCall: { toolCallId: 'withdraw', kind: 'execute', title: 'Bash', rawInput: { command: 'npm test -- draft.test.ts' } },
            options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }],
          }, { cancellationSignal: controller.signal });
          await Promise.race([permission, withdrawal]);
        } finally {
          clearTimeout(timer);
        }
        await reply(client, 'Continuing without permission.');
        await wait(1000);
        return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
      }
      if (prompt === 'Delay next model acknowledgement') {
        nextModelChange = 'late';
        await reply(client, 'Model change fixture ready.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Reject retry after releasing model acknowledgement') {
        nextModelChange = 'reject-after-acknowledgement';
        await reply(client, 'Model retry fixture ready.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Release model acknowledgement') {
        if (!releaseModelAcknowledgement) throw acp.RequestError.invalidParams();
        releaseModelAcknowledgement();
        releaseModelAcknowledgement = undefined;
        // Let the ACP handler queue its response before reporting release.
        await wait(0);
        await reply(client, 'Model acknowledgement released.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Reject next model change' || prompt === 'Time out next model change'
        || prompt === 'Keep current model on next change') {
        nextModelChange = prompt === 'Reject next model change' ? 'reject'
          : prompt === 'Time out next model change' ? 'timeout' : 'keep';
        await reply(client, 'Model change fixture ready.');
        return { stopReason: 'end_turn' };
      }
      // Claude's shape (design/evidence/sbd4s3-limits-2026-12-18): fractions, resets in seconds.
      const limitLevel = new Map([['Report limit', [0.19, 'allowed']], ['Report limit warning', [0.84, 'allowed_warning']], ['Report limit reached', [1, 'rejected']], ['Stop at the limit', [1, 'rejected']]]).get(prompt);
      if (limitLevel) {
        const [used, status] = limitLevel;
        quotaUsed = Math.round(used * 100);
        const now = Math.floor(Date.now() / 1000);
        const rateLimit = { status, resetsAt: now + 7200, rateLimitType: 'five_hour', unifiedWindows: {
          five_hour: { utilization: used, resetsAt: now + 7200, status },
          seven_day: { utilization: 0.21, resetsAt: now + 3 * 86400, status: 'allowed' },
        } };
        await update(client, { sessionUpdate: 'usage_update', used: 1432, size: profile?.contextWindow ?? 10000,
          ...(profile?.reportsLimits ? { _meta: { '_claude/rateLimit': rateLimit } } : {}) });
        // How both real bridges end a turn the account refuses.
        if (prompt === 'Stop at the limit') throw new acp.RequestError(-32003, 'You have hit your limit.');
        await reply(client, status === 'rejected' ? 'You have hit your limit.' : 'Reported the limit.');
        return { stopReason: 'end_turn' };
      }
      // A turn the agent ends as cancelled by itself, with no Stop from the person.
      if (prompt === 'End cancelled') {
        await reply(client, 'Partly done.');
        return { stopReason: 'cancelled' };
      }
      if (prompt === 'Report zero usage') {
        await update(client, { sessionUpdate: 'usage_update', used: 0, size: 10000 });
        await reply(client, 'Reported zero usage.');
        return { stopReason: 'end_turn' };
      }
      // Claude's bridge reports a client-provided server that did not start as a message with _meta.claudeCode.
      if (prompt === 'Report MCP trouble') {
        const server = sessionDelivery?.mcpServers?.[0]?.name ?? 'missing';
        await update(client, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n\n> **MCP server failed to start:** connection closed\n\n' },
          _meta: { claudeCode: { kind: 'mcpServerStatus', server, status: 'failed' } },
        });
        await update(client, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Two need a sign-in.' },
          _meta: { claudeCode: { kind: 'mcpServerStatus', servers: ['tracker', 'docs'], status: 'needs-auth' } },
        });
        return { stopReason: 'end_turn' };
      }
      // MCP sign-in the way Claude's and Codex's bridges ask for it: an ACP URL elicitation, then elicitation/complete.
      if (prompt === '/mcp') {
        await reply(client, '**MCP servers:** 2 (1 needs authentication)\n\n**Needs authentication**\n- `tracker`');
        return { stopReason: 'end_turn' };
      }
      if (prompt?.startsWith('Sign in') || prompt === '/mcp reconnect') {
        const later = prompt === 'Sign in after the reply' || prompt === '/mcp reconnect';
        const url = prompt === 'Sign in to a file' ? 'file:///etc/hosts' : 'https://auth.example.test/authorize?state=fake';
        const elicitationId = `fake-sign-in-${Date.now()}`;
        const controller = new AbortController();
        const ask = async () => {
          const response = await client.request(acp.methods.client.elicitation.create, {
            mode: 'url', sessionId: activeSession, message: 'Authenticate with MCP server tracker', url, elicitationId,
          }, { cancellationSignal: controller.signal });
          if (response.action === 'accept') {
            await wait(prompt === 'Sign in slowly' ? 4_000 : 300);
            await client.notify(acp.methods.client.elicitation.complete, { elicitationId });
          }
          return response.action;
        };
        if (later) {
          await reply(client, 'Reconnecting tracker.');
          setTimeout(() => void ask().catch(() => {}), 150);
          return { stopReason: 'end_turn' };
        }
        if (prompt === 'Sign in then give up') setTimeout(() => controller.abort(), 600);
        const action = await ask().catch(() => 'withdrawn');
        await reply(client, `Sign-in: ${action}.`);
        return { stopReason: 'end_turn' };
      }
      if (prompt?.includes('ask withdraw')) {
        const controller = new AbortController();
        let timer;
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve(null);
          }, 600);
        });
        const requestPromise = client.request(acp.methods.client.elicitation.create, {
          mode: 'form',
          sessionId: activeSession,
          message: 'Confirm the optional cleanup?',
          requestedSchema: {
            type: 'object',
            properties: {
              cleanup: {
                type: 'string',
                oneOf: [
                  { const: 'yes', title: 'Run cleanup' },
                  { const: 'no', title: 'Skip cleanup' },
                ],
              },
            },
            required: ['cleanup'],
          },
        }, { cancellationSignal: controller.signal });
        void requestPromise.catch(() => {});
        const response = await Promise.race([requestPromise, timeoutPromise]);
        clearTimeout(timer);
        if (response === null) {
          await reply(client, 'Continuing without waiting for an answer.');
          await wait(700);
          if (cancelled) return { stopReason: 'cancelled' };
          return { stopReason: 'end_turn' };
        }
        if (response.action === 'cancel') {
          await reply(client, 'Cancelled.');
          return { stopReason: 'cancelled' };
        }
        if (response.action === 'decline') {
          await reply(client, 'Skipped.');
          return { stopReason: 'end_turn' };
        }
        await reply(client, `You chose ${String(response.content?.cleanup ?? '')}.`);
        return { stopReason: 'end_turn' };
      }
      if (
        prompt?.includes('ask me')
        || prompt?.includes('ask a form')
        || prompt?.includes('ask multi other')
        || prompt?.includes('ask codex other')
        || prompt?.includes('ask other')
        || prompt?.includes('ask secret')
        || prompt?.includes('ask rules')
        || prompt?.includes('ask datetime')
        || prompt?.includes('ask nested')
      ) {
        const isSecretPrompt = prompt.includes('ask secret');
        const elicitation = prompt.includes('ask a form') ? {
          mode: 'form',
          sessionId: activeSession,
          message: 'Configure the test run before I start.',
          requestedSchema: {
            type: 'object',
            properties: {
              branch: {
                type: 'string',
                title: 'Branch name',
                description: 'Name for the new test branch.',
              },
              targets: {
                type: 'array',
                title: 'Targets',
                description: 'Pick one or more environments.',
                items: {
                  anyOf: [
                    { const: 'linux', title: 'Linux' },
                    { const: 'macos', title: 'macOS' },
                    { const: 'windows', title: 'Windows' },
                  ],
                },
              },
            },
            required: ['branch'],
          },
        } : prompt.includes('ask multi other') ? {
          mode: 'form',
          sessionId: activeSession,
          toolCallId: 'ask-multi-other',
          message: 'Which platforms should we target?',
          requestedSchema: {
            type: 'object',
            properties: {
              question_0: {
                type: 'array',
                title: 'Platforms',
                items: {
                  anyOf: [
                    { const: 'Linux', title: 'Linux' },
                    { const: 'macOS', title: 'macOS' },
                    { const: 'Windows', title: 'Windows' },
                  ],
                },
              },
              question_0_custom: {
                type: 'string',
                title: 'Other',
                description: 'Type your own answer to add to your selection above (optional).',
              },
            },
          },
        } : prompt.includes('ask codex other') ? {
          mode: 'form',
          sessionId: activeSession,
          toolCallId: 'ask-codex-other',
          message: 'Codex needs your input to continue.',
          requestedSchema: {
            type: 'object',
            properties: {
              q1: {
                title: 'Which database should we migrate first?',
                description: 'Database',
                type: 'string',
                oneOf: [
                  { const: 'SQLite', title: 'SQLite', description: 'Embedded store' },
                  { const: 'Postgres', title: 'Postgres' },
                  {
                    const: 'None of the above',
                    title: 'None of the above',
                    description: 'Provide a different answer in the note field.',
                  },
                ],
                _meta: { codex: { isOther: true, isSecret: false } },
              },
              q1_note: {
                type: 'string',
                title: 'Additional answer or note',
                _meta: { codex: { questionId: 'q1', role: 'user_note', isSecret: false } },
              },
            },
            required: ['q1'],
          },
        } : prompt.includes('ask secret') ? {
          mode: 'form',
          sessionId: activeSession,
          toolCallId: 'ask-secret',
          message: 'Codex needs your input to continue.',
          requestedSchema: {
            type: 'object',
            properties: {
              api_token: {
                type: 'string',
                title: 'API token',
                description: 'Paste the deployment token.',
                _meta: { codex: { isOther: false, isSecret: true } },
              },
            },
            required: ['api_token'],
          },
        } : prompt.includes('ask rules') ? {
          mode: 'form',
          sessionId: activeSession,
          toolCallId: 'ask-rules',
          message: 'Enter release branch details.',
          requestedSchema: {
            type: 'object',
            properties: {
              branch: {
                type: 'string',
                title: 'Branch name',
                description: 'Must start with feat/.',
                pattern: '^feat/.+$',
                minLength: 3,
              },
              contact: {
                type: 'string',
                title: 'Contact email',
                format: 'email',
              },
            },
            required: ['branch', 'contact'],
          },
        } : prompt.includes('ask datetime') ? {
          mode: 'form',
          sessionId: activeSession,
          toolCallId: 'ask-datetime',
          message: 'Schedule the deployment window.',
          requestedSchema: {
            type: 'object',
            properties: {
              deploy_at: {
                type: 'string',
                title: 'Deploy at',
                format: 'date-time',
                default: '2026-12-14T15:30:00Z',
              },
            },
            required: ['deploy_at'],
          },
        } : prompt.includes('ask other') ? {
          mode: 'form',
          sessionId: activeSession,
          toolCallId: 'ask-other',
          message: 'Which test runner should I configure?',
          requestedSchema: {
            type: 'object',
            properties: {
              question_0: {
                type: 'string',
                title: 'Test runner',
                oneOf: [
                  { const: 'Vitest', title: 'Vitest', description: 'Fast Vite-native runner' },
                  { const: 'Playwright', title: 'Playwright', description: 'End-to-end browser tests' },
                ],
              },
              question_0_custom: {
                type: 'string',
                title: 'Other',
                description: 'Type your own answer, or add a note to the option you chose above (optional).',
              },
            },
          },
        } : prompt.includes('ask nested') ? {
          mode: 'form',
          sessionId: activeSession,
          message: 'Provide structured deployment settings.',
          requestedSchema: {
            type: 'object',
            properties: {
              config: {
                type: 'object',
                title: 'Deployment config',
                properties: { region: { type: 'string' } },
              },
            },
            required: ['config'],
          },
        } : {
          mode: 'form',
          sessionId: activeSession,
          message: 'Which storage backend should we use?',
          requestedSchema: {
            type: 'object',
            properties: {
              storage: {
                type: 'string',
                oneOf: [
                  { const: 'sqlite', title: 'SQLite' },
                  { const: 'postgres', title: 'PostgreSQL' },
                  { const: 'memory', title: 'In-memory' },
                ],
              },
            },
            required: ['storage'],
          },
        };
        const response = await client.request(acp.methods.client.elicitation.create, elicitation);
        if (response.action === 'cancel') {
          await reply(client, 'Cancelled.');
          return { stopReason: 'cancelled' };
        }
        if (response.action === 'decline') {
          await reply(client, 'Skipped.');
          return { stopReason: 'end_turn' };
        }
        if (isSecretPrompt) {
          const secret = typeof response.content?.api_token === 'string' ? response.content.api_token : '';
          await reply(client, `Secret received (${secret.length} chars).`);
          return { stopReason: 'end_turn' };
        }
        const entries = Object.entries(response.content ?? {});
        const summary = entries.length === 1
          ? (Array.isArray(entries[0][1]) ? entries[0][1].join(', ') : String(entries[0][1]))
          : entries.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ');
        await reply(client, `You chose ${summary}.`);
        return { stopReason: 'end_turn' };
      }
      const fileChange = prompt?.includes('change the file');
      const outsideWorkspace = prompt?.includes('outside the workspace');
      if (fileChange && !outsideWorkspace && currentModeId === profile.editModeId) {
        await reply(client, `Workspace edit accepted in ${currentModeId} mode.`);
        return { stopReason: 'end_turn' };
      }
      const sandbox = prompt?.includes('more access');
      const mcpTool = profile.mcpToolPrompt && prompt?.includes('use the tool');
      if (prompt === 'Run the slow tests') {
        // Each part waits for an answer, so a test sees the command before, between and after its output.
        const goOn = () => client.request(acp.methods.client.session.requestPermission, {
          sessionId: activeSession,
          toolCall: { toolCallId: 'go-on', kind: 'execute', rawInput: { command: 'go on' } },
          options: [{ kind: 'allow_once', optionId: 'allow', name: 'Allow' }, { kind: 'reject_once', optionId: 'deny', name: 'No' }],
        });
        const write = async (from, to) => {
          for (let i = from; i <= to; i += 1) {
            await update(client, { sessionUpdate: 'tool_call_update', toolCallId: 'slow-test', _meta: { terminal_output_delta: { terminal_id: 'slow-test', data: `✓ test ${i}\n` } } });
          }
        };
        await update(client, { sessionUpdate: 'tool_call', toolCallId: 'slow-test', kind: 'execute', title: 'npm test', status: 'in_progress', rawInput: { command: 'npm test', description: 'Run the slow tests' } });
        await goOn();
        await write(1, 40);
        await goOn();
        await write(41, 60);
        await goOn();
        await write(61, 80);
        await update(client, { sessionUpdate: 'tool_call_update', toolCallId: 'slow-test', _meta: { terminal_output_delta: { terminal_id: 'slow-test', data: '\nTests  80 passed (80)\n' } } });
        await update(client, { sessionUpdate: 'tool_call_update', toolCallId: 'slow-test', status: 'completed' });
        await reply(client, 'All 80 tests pass.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Build and go on' || prompt === 'Build and hang') {
        // As recorded from Claude: the command ends after the turn, and Claude then says so without a message.
        const id = 'later';
        const meta = (_meta, fields = {}) => update(client, { sessionUpdate: 'tool_call_update', toolCallId: id, _meta, ...fields });
        await update(client, { sessionUpdate: 'tool_call', toolCallId: id, kind: 'execute', title: 'npm run build', status: 'pending', rawInput: { command: 'npm run build', description: 'Build the app' }, _meta: { terminal_info: { terminal_id: id } } });
        await meta({ claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', backgroundTaskId: 'b2' } } });
        await meta({ claudeCode: { toolName: 'Bash' } }, { status: 'completed' });
        await reply(client, 'The build is started.');
        const say = (text) => update(client, { sessionUpdate: 'agent_message_chunk', messageId: 'msg_own', content: { type: 'text', text } });
        void (async () => {
          await wait(300);
          await meta({ terminal_output: { terminal_id: id, data: 'built\n\n[exited with code 0]\n' } });
          await meta({ terminal_exit: { terminal_id: id, exit_code: null, signal: null } });
          await update(client, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '> a notice' } });
          await wait(100);
          await say('The build ');
          await say('is done.');
          if (prompt === 'Build and hang') return;
          await update(client, { sessionUpdate: 'tool_call', toolCallId: 'own-look', kind: 'read', title: 'Read dist/index.js', status: 'in_progress', locations: [{ path: 'dist/index.js' }] });
          // It goes on when it is allowed to, so a test sees the turn for as long as it needs.
          await client.request(acp.methods.client.session.requestPermission, {
            sessionId: activeSession,
            toolCall: { toolCallId: 'own-go-on', kind: 'execute', rawInput: { command: 'go on' } },
            options: [{ kind: 'allow_once', optionId: 'allow', name: 'Allow' }, { kind: 'reject_once', optionId: 'deny', name: 'No' }],
          });
          await update(client, { sessionUpdate: 'tool_call_update', toolCallId: 'own-look', status: 'completed' });
          await say('It looks right.');
          await update(client, { sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 0.01, currency: 'USD' }, _meta: { '_claude/origin': { kind: 'task-notification' } } });
        })().catch(() => undefined);
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Leave commands running' || prompt === 'End the commands') {
        const meta = (toolCallId, _meta, fields = {}) => update(client, { sessionUpdate: 'tool_call_update', toolCallId, _meta, ...fields });
        const wrote = (id, data) => ({ terminal_id: id, data });
        if (prompt === 'Leave commands running') {
          // As recorded from Claude: completed once it is in the background, and no exit.
          await update(client, { sessionUpdate: 'tool_call', toolCallId: 'serve', kind: 'execute', title: 'npm run dev', status: 'pending', rawInput: { command: 'npm run dev', description: 'Start the web app' }, _meta: { terminal_info: { terminal_id: 'serve' } } });
          await meta('serve', { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', backgroundTaskId: 'b1' } } });
          await meta('serve', { terminal_output_delta: wrote('serve', 'Command running in background with ID: b1. Output is being written to: /tmp/b1.output.') });
          await meta('serve', { claudeCode: { toolName: 'Bash' } }, { status: 'completed' });
          // As recorded from Codex: it stays in progress when the turn ends.
          await update(client, { sessionUpdate: 'tool_call', toolCallId: 'watch', kind: 'execute', title: 'npm run watch', status: 'in_progress', rawInput: { command: 'npm run watch' }, _meta: { terminal_info: { terminal_id: 'watch' } } });
          await meta('watch', { terminal_output_delta: wrote('watch', 'watching\n') });
          await reply(client, 'Both are started.');
        } else {
          await meta('serve', { terminal_output: wrote('serve', 'port 5173 is taken\n\n[exited with code 1]\n') });
          await meta('serve', { terminal_exit: { terminal_id: 'serve', exit_code: null, signal: null } });
          await meta('watch', { terminal_output_delta: wrote('watch', 'done\n') });
          await meta('watch', { terminal_exit: { terminal_id: 'watch', exit_code: 0, signal: null } }, { status: 'completed' });
          await reply(client, 'Both ended.');
        }
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Watch the checks' || prompt === 'Leave the checks watched') {
        const title = 'cd app && gh pr checks 733 --watch --interval 30';
        const step = { toolCallId: prompt, kind: 'execute', title, rawInput: { command: title } };
        await reply(client, 'The pull request is open.');
        await update(client, { sessionUpdate: 'tool_call', ...step, status: 'in_progress', _meta: { terminal_info: { terminal_id: prompt } } });
        if (prompt === 'Watch the checks') {
          while (!cancelled) await wait(25);
          return { stopReason: 'cancelled' };
        }
        await update(client, { sessionUpdate: 'tool_call_update', toolCallId: prompt, _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', backgroundTaskId: 'b3' } } } });
        await update(client, { sessionUpdate: 'tool_call_update', toolCallId: prompt, status: 'completed', _meta: { claudeCode: { toolName: 'Bash' } } });
        await reply(client, 'I will merge it when the checks pass.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Look around') {
        const steps = [
          { toolCallId: 'look-read', kind: 'read', title: 'Read the draft code', locations: [{ path: 'src/chat/draft.ts' }, { path: 'src/chat/store.ts' }] },
          { toolCallId: 'look-read-2', kind: 'read', title: 'Read the tests', locations: [{ path: 'src/chat/draft.test.ts' }] },
          { toolCallId: 'look-search', kind: 'search', title: 'Search for saveDraft' },
          { toolCallId: 'look-test', kind: 'execute', title: 'cd app && npm test 2>&1 | tail -40', status: 'failed', rawInput: { command: 'cd app && npm test 2>&1 | tail -40', description: 'Run the tests' } },
          { toolCallId: 'look-lint', kind: 'execute', title: 'npm run lint' },
        ];
        for (const { status = 'completed', ...step } of steps) {
          await update(client, { sessionUpdate: 'tool_call', ...step, status: 'in_progress' });
          if (step.toolCallId === 'look-test') {
            await update(client, { sessionUpdate: 'tool_call_update', toolCallId: step.toolCallId, _meta: { terminal_output_delta: { terminal_id: step.toolCallId, data: '\u001b[31m✗\u001b[39m keeps the draft\nTests  1 failed | 11 passed (12)\n' } } });
          }
          await update(client, { sessionUpdate: 'tool_call_update', toolCallId: step.toolCallId, status });
        }
        await reply(client, 'The draft is saved in the store. One test fails.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Ask for two permissions') {
        const outcomes = await Promise.all(['first', 'second'].map(async (id) => {
          const { outcome } = await client.request(acp.methods.client.session.requestPermission, {
            sessionId: activeSession,
            toolCall: { toolCallId: id, kind: 'execute', rawInput: { command: `echo ${id}` } },
            options: [
              { kind: 'allow_once', optionId: `${id}-allow`, name: 'Allow' },
              { kind: 'reject_once', optionId: `${id}-deny`, name: 'No' },
            ],
          });
          return outcome.outcome === 'selected' ? outcome.optionId : 'cancelled';
        }));
        await reply(client, outcomes.join(', '));
        return { stopReason: 'end_turn' };
      }
      const conflicting = prompt === 'Ask with conflicting ids';
      const unknown = prompt === 'Ask for an unknown action';
      const permanent = prompt?.includes('permanent only');
      if (fileChange || sandbox || mcpTool || conflicting || unknown || permanent || prompt?.includes('run the tests')) {
        const toolCall = fileChange ? {
          toolCallId: 'edit', kind: 'edit', title: 'Edit files',
          locations: ['draft.ts', 'draft.test.ts'].map((name) => ({
            path: outsideWorkspace ? resolve('..', 'outside-workspace', name) : `src/chat/${name}`,
          })),
        } : sandbox ? {
          toolCallId: 'sandbox', kind: 'other', title: 'Additional sandbox permissions',
          locations: [{ path: '/tmp/draft-cache' }],
          rawInput: { permissions: { fileSystem: { write: ['/tmp/draft-cache'] }, network: { enabled: true } } },
        } : mcpTool ? {
          toolCallId: 'mcp', name: 'mcp__slack__send_message', kind: 'other', title: 'slack: send_message',
          rawInput: { channel: 'demo', text: 'Draft ready for review' },
        } : unknown ? { toolCallId: 'unknown', kind: 'execute', title: 'Run command' }
          : { toolCallId: 'tests', kind: 'execute', title: 'Bash', rawInput: { command: 'npm test -- sleep.test.ts' } };
        const allow = sandbox ? {
          ...profile.sandboxAllow,
          ...(prompt.includes('strict review') && profile.sandboxAllowScope === 'turn'
            ? { optionId: 'allow_permissions_turn_strict_auto_review' } : {}),
        } : profile.permissionOptions[0];
        const options = permanent ? [
          { kind: 'allow_always', optionId: 'always', name: 'Always allow' },
          { kind: 'reject_always', optionId: 'never', name: 'Always reject' },
        ] : [allow, ...profile.permissionOptions.slice(1)];
        if (conflicting) options.push({ ...allow, kind: 'allow_always' });
        const { outcome } = await client.request(acp.methods.client.session.requestPermission, {
          sessionId: activeSession,
          toolCall,
          options,
        });
        if (outcome.outcome === 'cancelled') return { stopReason: 'cancelled' };
        await reply(client, outcome.optionId === allow.optionId ? 'It ran.' : 'It did not run.');
        return { stopReason: 'end_turn' };
      }
      // A long answer in many small pieces. Each word is different, so a lost, doubled or misplaced piece shows.
      const count = /^Count (\w+) to (\d+)$/.exec(prompt ?? '');
      if (count) {
        for (let n = 1; n <= Number(count[2]) && !cancelled; n++) {
          await reply(client, `${n > 1 ? ' ' : ''}${count[1]}${n}`);
          await wait(15);
        }
        return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
      }
      if (prompt === 'Say nothing') {
        while (!cancelled) await wait(25);
        return { stopReason: 'cancelled' };
      }
      await reply(client, 'I found where the draft is saved.');
      await update(client, {
        sessionUpdate: 'tool_call', toolCallId: 'draft', title: 'Read the draft store',
        kind: 'read', status: 'in_progress', locations: [{ path: 'src/chat/draft.ts' }],
      });
      await update(client, { sessionUpdate: 'usage_update', used: 1432, size: profile.contextWindow ?? 10000 });
      if (prompt === 'End the conversation' || prompt === 'End the conversation later') {
        await wait(prompt === 'End the conversation' ? 250 : 1500);
        process.exit(1);
      }
      if (prompt === 'Wait here') {
        while (!cancelled) await wait(25);
        return { stopReason: 'cancelled' };
      }
      if (prompt === 'Reply after a moment') {
        for (let waited = 0; waited < 600 && !cancelled; waited += 25) await wait(25);
        if (cancelled) return { stopReason: 'cancelled' };
        await reply(client, 'Replied after a moment.');
        return { stopReason: 'end_turn' };
      }
      if (prompt === 'Fail this turn') {
        await wait(300);
        throw new acp.RequestError(-32603, 'The turn failed.');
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
