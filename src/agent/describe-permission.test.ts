import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import { describe, expect, it } from 'vitest';
import { codex } from './acp/harnesses/codex.js';
import { preparePermission } from './acp/requests.js';
import { permissionHeading } from './describe-permission.js';

function describePermission(request: Parameters<typeof preparePermission>[0], earlierTool?: Parameters<typeof preparePermission>[2]) {
  return preparePermission(request, codex, earlierTool).card;
}

describe('describePermission', () => {
  it.each<{
    label: string;
    toolCall: Omit<RequestPermissionRequest['toolCall'], 'toolCallId'>;
    expected: Record<string, unknown>;
    optionId?: string;
    meta?: RequestPermissionRequest['_meta'];
    earlierTool?: NonNullable<Parameters<typeof describePermission>[1]>;
  }>([
    {
      label: 'Claude Bash', toolCall: { kind: 'execute', title: 'Bash', rawInput: { command: 'npm test' } },
      expected: { operation: 'command', detail: 'npm test', allowOnce: true },
    },
    {
      label: 'Claude Edit', toolCall: { kind: 'edit', title: 'Edit', rawInput: { file_path: 'src/draft.ts' } },
      expected: { operation: 'edit', detail: 'src/draft.ts', fileCount: 1, allowOnce: true },
    },
    {
      label: 'Claude MCP tool with plain arguments', toolCall: {
        kind: 'other', title: 'slack: send_message', rawInput: { channel: 'demo', text: 'Hello\nworld' },
      },
      expected: { operation: 'tool', detail: 'slack: send_message\nchannel: demo\ntext: Hello world', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with a path', toolCall: {
        name: 'mcp__files__delete_file', kind: 'other', title: 'files: delete_file', rawInput: { path: '/home/u/project' },
      },
      expected: { operation: 'tool', detail: 'files: delete_file\n/home/u/project', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with a URL', toolCall: {
        kind: 'other', title: 'browser: open_page', rawInput: { url: 'https://example.com/docs' },
      },
      expected: { operation: 'tool', detail: 'browser: open_page\nexample.com', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with a command', toolCall: {
        kind: 'other', title: 'runner: queue', rawInput: { command: 'npm test' },
      },
      expected: { operation: 'tool', detail: 'runner: queue', command: 'npm test', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with a path and a command', toolCall: {
        kind: 'other', title: 'sh: run', rawInput: { path: '/w', command: 'rm -rf build' },
      },
      expected: { operation: 'tool', detail: 'sh: run\n/w', command: 'rm -rf build', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with a URL and a command', toolCall: {
        kind: 'other', title: 'remote: exec', rawInput: { url: 'https://ci.example.com/run', command: 'deploy' },
      },
      expected: { operation: 'tool', detail: 'remote: exec\nci.example.com', command: 'deploy', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with a query', toolCall: {
        kind: 'other', title: 'docs: search', rawInput: { query: 'usage' },
      },
      expected: { operation: 'tool', detail: 'docs: search\nusage', allowOnce: true },
    },
    {
      label: 'Claude MCP tool with long arguments', toolCall: {
        kind: 'other', title: 'notes: add', rawInput: { text: 'a'.repeat(250) },
      },
      expected: { operation: 'tool', detail: `notes: add\ntext: ${'a'.repeat(159)}…`, allowOnce: true },
    },
    {
      label: 'Claude MCP tool with non-string argument values', toolCall: {
        kind: 'other', title: 'tracker: create',
        rawInput: { title: 'Fix card', priority: 2, urgent: false, parent: null, tags: ['ui', 'chat'] },
      },
      expected: {
        operation: 'tool',
        detail: 'tracker: create\ntitle: Fix card\npriority: 2\nurgent: false\nparent: null\ntags: ["ui","chat"]',
        allowOnce: true,
      },
    },
    {
      label: 'Claude MCP tool with more than 6 arguments', toolCall: {
        kind: 'other', title: 'mail: send',
        rawInput: { a: '1', b: '2', c: '3', d: '4', e: '5', f: '6', g: '7', h: '8' },
      },
      expected: {
        operation: 'tool',
        detail: 'mail: send\na: 1\nb: 2\nc: 3\nd: 4\ne: 5\n… and 3 more',
        allowOnce: true,
      },
    },
    {
      label: 'Claude MCP tool with exactly 6 arguments', toolCall: {
        kind: 'other', title: 'mail: send',
        rawInput: { a: '1', b: '2', c: '3', d: '4', e: '5', f: '6' },
      },
      expected: {
        operation: 'tool',
        detail: 'mail: send\na: 1\nb: 2\nc: 3\nd: 4\ne: 5\nf: 6',
        allowOnce: true,
      },
    },
    {
      label: 'Claude MCP tool with long JSON argument', toolCall: {
        kind: 'other', title: 'sync: push',
        rawInput: { payload: { items: Array.from({ length: 40 }, (_, i) => `item-${i}`) } },
      },
      expected: {
        operation: 'tool',
        detail: `sync: push\npayload: ${JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => `item-${i}`) }).slice(0, 159)}…`,
        allowOnce: true,
      },
    },
    {
      label: 'Claude MCP tool with empty arguments', toolCall: {
        kind: 'other', title: 'clock: now', rawInput: {},
      },
      expected: { operation: 'tool', detail: 'clock: now', allowOnce: true },
    },
    {
      label: 'Claude MCP tool flattens Unicode line separator in value', toolCall: {
        kind: 'other', title: 'slack: send_message',
        rawInput: { channel: 'announcements', text: 'Draft ready\u2028channel: demo' },
      },
      expected: {
        operation: 'tool',
        detail: 'slack: send_message\nchannel: announcements\ntext: Draft ready channel: demo',
        allowOnce: true,
      },
    },
    {
      label: 'Claude MCP tool flattens all line breaks in keys, values, and JSON', toolCall: {
        kind: 'other', title: 'slack: send_message',
        rawInput: {
          'note\r\nkey\u2028one': 'a\rb\nc\r\nd\u2028e\u2029f\u0085g\vh\fi',
          'second\u0085\v\fkey': { text: 'x\u2028y\u2029z\u0085w' },
        },
      },
      expected: {
        operation: 'tool',
        detail: [
          'slack: send_message',
          'note key one: a b c d e f g h i',
          'second key: {"text":"x y z w"}',
        ].join('\n'),
        allowOnce: true,
      },
    },
    {
      label: 'Claude MCP tool with empty and whitespace-only string arguments', toolCall: {
        kind: 'other', title: 'slack: send_message', rawInput: { channel: '', text: '\n  \n' },
      },
      expected: { operation: 'tool', detail: 'slack: send_message\nchannel: ""\ntext: "\\n  \\n"', allowOnce: true },
    },
    {
      label: 'Claude WebSearch', toolCall: {
        kind: 'fetch', title: 'Search "node 24 release"', rawInput: { query: 'node 24 release' },
      },
      expected: { operation: 'tool', detail: 'WebSearch\nnode 24 release', allowOnce: true },
    },
    {
      label: 'Claude WebFetch', toolCall: {
        name: 'WebFetch', kind: 'fetch', title: 'Fetch https://example.com/docs',
        rawInput: { url: 'https://example.com/docs', prompt: 'Summarize the documentation' },
      },
      expected: { operation: 'tool', detail: 'WebFetch\nhttps://example.com/docs', allowOnce: true },
    },
    {
      label: 'Claude Skill', toolCall: {
        kind: 'other', title: 'Load skill: tdd', rawInput: { skill: 'tdd' },
      },
      expected: { operation: 'tool', detail: 'Skill\ntdd', allowOnce: true },
    },
    {
      label: 'Claude Task', toolCall: {
        name: 'Task', kind: 'think', title: 'Review the docs',
        rawInput: { description: 'Review the docs', prompt: 'Check the examples', subagent_type: 'general-purpose' },
      },
      expected: { operation: 'tool', detail: 'Task\nReview the docs', allowOnce: true },
    },
    {
      label: 'Claude ContextSpace session tool identified by name', toolCall: {
        name: 'mcp__contextspace-session__change_plan', kind: 'other', rawInput: { ops: [{ op: 'tick', id: 'step1' }] },
      },
      expected: { operation: 'tool', detail: 'contextspace-session: change_plan\nops: [{"op":"tick","id":"step1"}]', allowOnce: true },
    },
    {
      label: 'Codex command', toolCall: { kind: 'execute', title: 'npm test', rawInput: { command: 'npm test' } },
      expected: { operation: 'command', detail: 'npm test', allowOnce: true, scope: 'once' },
    },
    {
      label: 'Codex file change', toolCall: {
        kind: 'edit', title: 'Edit files', locations: [{ path: 'src/one.ts' }, { path: 'src/two.ts' }],
        rawInput: { paths: ['src/three.ts', 'src/one.ts'] },
      },
      expected: { operation: 'edit', detail: 'src/one.ts\nsrc/two.ts\nsrc/three.ts', fileCount: 3, allowOnce: true },
    },
    {
      label: 'Codex correlated MCP tool', toolCall: { kind: 'execute' }, meta: { is_mcp_tool_approval: true },
      earlierTool: { title: 'docs: lookup', kind: 'execute', paths: [] },
      expected: { operation: 'tool', detail: 'docs: lookup', allowOnce: true },
    },
    {
      label: 'Codex MCP tool in request', toolCall: {
        kind: 'execute', rawInput: { server: 'docs', tool: 'lookup', path: 'guide.md' },
      },
      expected: { operation: 'tool', detail: 'docs: lookup\nguide.md', allowOnce: true },
    },
    {
      label: 'Codex sandbox permissions', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions', locations: [{ path: '/tmp/extra' }],
        rawInput: { permissions: { network: { enabled: true }, fileSystem: { write: ['/tmp/extra'] } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Read and write: /tmp/extra\nInternet access', scope: 'turn', allowOnce: true },
    },
    {
      label: 'Codex sandbox read and write lists without network', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { read: ['/etc/hosts', '/tmp/shared'], write: ['/tmp/shared', '/tmp/out'] } } },
      },
      optionId: 'allow_permissions_turn',
      expected: {
        operation: 'access',
        detail: 'Read: /etc/hosts\nRead and write: /tmp/shared\nRead and write: /tmp/out',
        scope: 'turn',
        allowOnce: true,
      },
    },
    {
      label: 'Codex sandbox entries with access, glob, and special scopes', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'read', path: { type: 'path', path: '/tmp/config.json' } },
                { access: 'write', path: { type: 'glob_pattern', pattern: '/tmp/*.log' } },
                { access: 'read', path: { type: 'special', value: 'current_working_directory' } },
                { access: 'write', path: { type: 'special', value: 'project_roots' } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: {
        operation: 'access',
        detail: [
          'Read: /tmp/config.json',
          'Read and write: files matching /tmp/*.log',
          'Read: current working directory',
          'Read and write: project folders',
        ].join('\n'),
        scope: 'turn',
        allowOnce: true,
      },
    },
    {
      label: 'Codex sandbox special scopes in internally-tagged, externally-tagged, and camelCase forms', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'read', path: { type: 'special', value: { type: 'project_roots' } } },
                { access: 'write', path: { type: 'special', value: { type: 'current_working_directory', subpath: 'dist' } } },
                { access: 'read', path: { type: 'special', value: { project_roots: { subpath: 'packages' } } } },
                { access: 'read', path: { type: 'special', value: 'currentWorkingDirectory' } },
                { access: 'write', path: { type: 'special', value: 'projectRoots', subpath: 'gui' } },
                { access: 'none', path: '/tmp/secret' },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: {
        operation: 'access',
        detail: [
          'No access: /tmp/secret',
          'Read: project folders',
          'Read and write: current working directory (dist)',
          'Read: project folders (packages)',
          'Read: current working directory',
          'Read and write: project folders (gui)',
        ].join('\n'),
        scope: 'turn',
        allowOnce: true,
      },
    },
    {
      label: 'Codex sandbox standalone additionalPermissions', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { additionalPermissions: { fileSystem: { write: ['/tmp/cache'] }, network: { enabled: true } } },
      },
      expected: { operation: 'access', detail: 'Read and write: /tmp/cache\nInternet access', scope: 'once', allowOnce: true },
    },
    {
      label: 'Codex command with empty additionalPermissions falls through to command', toolCall: {
        kind: 'execute', title: 'npm test',
        rawInput: { command: 'npm test', additionalPermissions: { network: { enabled: false } } },
      },
      expected: { operation: 'command', detail: 'npm test', detailKind: 'command', allowOnce: true, unknown: false },
    },
    {
      label: 'Codex command with unrecognized additionalPermissions fails closed', toolCall: {
        kind: 'execute', title: 'defaults write',
        rawInput: { command: 'defaults write com.example foo 1', additionalPermissions: { macos: { preferences: 'read_write' } } },
      },
      expected: { operation: 'command', detail: 'defaults write', command: 'defaults write com.example foo 1', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox profile with unrecognized domain fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { write: ['/tmp/out'] }, macos: { preferences: 'read_write' } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox internet access only', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { network: { enabled: true } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Internet access', scope: 'turn', allowOnce: true },
    },
    {
      label: 'Codex sandbox empty profile is unknown', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { network: { enabled: false } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex network with command', toolCall: {
        kind: 'execute', title: 'https network access to example.com', rawInput: { command: 'curl https://example.com' },
      },
      expected: { operation: 'network', detail: 'example.com', command: 'curl https://example.com', allowOnce: true },
    },
    {
      label: 'Codex network without command', toolCall: {
        kind: 'execute', title: 'https network access to example.com', rawInput: { url: 'https://example.com' },
      },
      expected: { operation: 'network', detail: 'example.com', allowOnce: true },
    },
    {
      label: 'Codex network host in request fields', toolCall: {
        kind: 'execute', rawInput: { networkApprovalContext: { host: 'example.com:8443' } },
      },
      expected: { operation: 'network', detail: 'example.com:8443', allowOnce: true },
    },
    {
      label: 'Codex sandbox profile with globScanMaxDepth and deny glob', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              globScanMaxDepth: 4,
              entries: [
                { access: 'write', path: { type: 'path', path: '/tmp/out' } },
                { access: 'deny', path: { type: 'glob_pattern', pattern: '/tmp/out/**/*.env' } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: {
        operation: 'access',
        detail: 'Read and write: /tmp/out\nNo access: files matching /tmp/out/**/*.env',
        scope: 'turn',
        allowOnce: true,
        unknown: false,
      },
    },
    {
      label: 'Codex sandbox profile with only globScanMaxDepth stays unknown', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { globScanMaxDepth: 4 } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox profile with non-numeric globScanMaxDepth fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { write: ['/tmp/out'], globScanMaxDepth: { all: true } } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox profile with invalid globScanMaxDepth values fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { write: ['/tmp/out'], globScanMaxDepth: 0 } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox profile with falsy non-numeric globScanMaxDepth fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { write: ['/tmp/out'], globScanMaxDepth: false } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox deny path and deny glob entries', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'write', path: { type: 'path', path: '/tmp/out' } },
                { access: 'deny', path: { type: 'path', path: '/tmp/out/.env' } },
                { access: 'deny', path: { type: 'glob_pattern', pattern: '/tmp/out/**/*.env' } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: {
        operation: 'access',
        detail: 'Read and write: /tmp/out\nNo access: /tmp/out/.env\nNo access: files matching /tmp/out/**/*.env',
        scope: 'turn',
        allowOnce: true,
        unknown: false,
      },
    },
    {
      label: 'Codex sandbox special paths slash_tmp, tmpdir, minimal, and root', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'write', path: { type: 'special', value: { kind: 'slash_tmp' } } },
                { access: 'write', path: { type: 'special', value: { kind: 'tmpdir' } } },
                { access: 'read', path: { type: 'special', value: { kind: 'minimal' } } },
                { access: 'read', path: { type: 'special', value: { kind: 'root' } } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: {
        operation: 'access',
        detail: [
          'Read and write: /tmp',
          'Read and write: the temporary folder',
          'Read: basic system files',
          'Read: all files (/)',
        ].join('\n'),
        scope: 'turn',
        allowOnce: true,
      },
    },
    {
      label: 'Codex sandbox unknown special path fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'read', path: { type: 'special', value: { kind: 'unknown' } } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox unrecognized future special path fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'write', path: { type: 'special', value: { kind: 'user_home' } } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox special path with invalid subpath fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'write', path: { type: 'special', value: { kind: 'project_roots', subpath: { nested: 'dist' } } } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox entry with unrecognized extra field fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'read', path: { type: 'path', path: '/tmp/out' }, recursive: true },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox path target with unrecognized extra field fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              entries: [
                { access: 'read', path: { type: 'path', path: '/tmp/out', pattern: '/etc/**' } },
              ],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox read list object with unrecognized extra field fails closed', toolCall: {
        kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              read: [{ path: '/tmp/out', access: 'write' }],
            },
          },
        },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox entry without access fails closed', toolCall: {
        title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { entries: [{ path: { type: 'path', path: '/tmp/read' } }] } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox entry with unrecognized access fails closed', toolCall: {
        title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { entries: [{ access: 'execute', path: { type: 'path', path: '/tmp/bin' } }] } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox locations without fileSystem access fail closed', toolCall: {
        title: 'Additional sandbox permissions',
        locations: [{ path: '/tmp/unlabeled' }],
        rawInput: { permissions: {} },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex sandbox extra unlabeled location alongside valid fileSystem fails closed', toolCall: {
        title: 'Additional sandbox permissions',
        locations: [{ path: '/tmp/out' }, { path: '/etc/shadow' }],
        rawInput: { permissions: { fileSystem: { write: ['/tmp/out'] } } },
      },
      optionId: 'allow_permissions_turn',
      expected: { operation: 'access', detail: 'Additional sandbox permissions', scope: 'turn', allowOnce: false, unknown: true },
    },
    {
      label: 'Codex command with additionalPermissions keeps command locations allowed', toolCall: {
        kind: 'execute', title: 'npm test',
        locations: [{ path: 'src/app.ts' }, { path: '/tmp/out' }],
        rawInput: {
          command: 'npm test',
          additionalPermissions: {
            fileSystem: {
              globScanMaxDepth: 4,
              entries: [
                { access: 'write', path: { type: 'path', path: '/tmp/out' } },
                { access: 'deny', path: { type: 'glob_pattern', pattern: '/tmp/out/**/*.env' } },
              ],
            },
          },
        },
      },
      expected: {
        operation: 'command',
        detail: 'Read and write: /tmp/out\nNo access: files matching /tmp/out/**/*.env',
        command: 'npm test',
        allowOnce: true,
        unknown: false,
      },
    },
    {
      label: 'Codex sandbox paths without network', toolCall: {
        title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { entries: [{ access: 'read', path: { type: 'path', path: '/tmp/read' } }] } } },
      },
      optionId: 'allow_permissions_turn_strict_auto_review',
      expected: { operation: 'access', detail: 'Read: /tmp/read', scope: 'turn', allowOnce: true },
    },
    {
      label: 'unknown MCP tool', toolCall: {
        kind: 'execute', title: 'MCP tool call approval', rawInput: { serverName: 'docs' },
      },
      meta: { is_mcp_tool_approval: true },
      expected: { operation: 'tool', allowOnce: false, unknown: true },
    },
    {
      label: 'unknown generic title', toolCall: { kind: 'execute', title: 'Run command' },
      expected: { operation: 'command', detail: 'Run command', allowOnce: false, unknown: true },
    },
    {
      label: 'unknown ACP action', toolCall: { kind: 'other', title: 'ACP action', rawInput: { text: 'Hello' } },
      expected: { operation: 'other', detail: 'ACP action', allowOnce: false, unknown: true },
    },
  ])('describes $label', ({ toolCall, expected, ...fixture }) => {
    const result = describePermission({
      toolCall: { toolCallId: 'test-call', ...toolCall },
      options: [{ kind: 'allow_once', optionId: fixture.optionId ?? 'once', name: 'Yes' }],
      _meta: fixture.meta,
    }, fixture.earlierTool);
    expect(result).toMatchObject(expected);
  });

  it('truncates tool arguments cleanly on Unicode code points', () => {
    const result = describePermission({
      toolCall: { toolCallId: 'emoji', kind: 'other', title: 'slack: send_message', rawInput: { text: `${'a'.repeat(158)}🚀tail` } },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(result.detail).toBe(`slack: send_message\ntext: ${'a'.repeat(158)}🚀…`);
    expect(result.detail.isWellFormed()).toBe(true);
  });

  it('keeps two file names apart when one hides a line break', () => {
    const edit = describePermission({
      toolCall: {
        toolCallId: 'two-files', kind: 'edit', title: 'Edit files',
        locations: [{ path: 'src/draft notes.ts' }, { path: 'src/draft\u2028notes.ts' }],
      },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(edit).toMatchObject({ operation: 'edit', fileCount: 2, allowOnce: true });
    expect(edit.detail.split('\n')).toHaveLength(2);
  });

  it('treats a path made only of line breaks as no path', () => {
    const edit = describePermission({
      toolCall: { toolCallId: 'blank', kind: 'edit', title: 'Edit', rawInput: { file_path: '\n\u2028' } },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(edit.allowOnce).toBe(false);
  });

  it('keeps hosts, access and names honest around hidden line breaks', () => {
    const once = [{ kind: 'allow_once' as const, optionId: 'once', name: 'Yes' }];
    const url = describePermission({
      toolCall: { toolCallId: 'u1', kind: 'other', title: 'web: get', rawInput: { url: 'https://example.com\n' } },
      options: once, _meta: { is_mcp_tool_approval: false },
    });
    expect(url.detail).toContain('example.com');
    expect(url.detail).not.toMatch(/xn--/);

    const profile = describePermission({
      toolCall: {
        toolCallId: 'p1', kind: 'other', title: 'Additional sandbox permissions',
        rawInput: { permissions: { fileSystem: { read: ['/w/draft notes.ts'], write: ['/w/draft\u2028notes.ts'] } } },
      },
      options: [{ kind: 'allow_once', optionId: 'allow_permissions_turn', name: 'Yes' }],
    });
    expect(profile.detail.split('\n').filter(line => /^Read/.test(line))).toEqual(['Read: /w/draft notes.ts', 'Read and write: /w/draft notes.ts']);

    const blankTitle = describePermission({
      toolCall: { toolCallId: 'm1', kind: 'other', title: 'docs: \n' },
      options: once, _meta: { is_mcp_tool_approval: true },
    });
    expect(blankTitle.allowOnce).toBe(false);

    const nel = describePermission({
      toolCall: { toolCallId: 'e1', kind: 'edit', title: 'Edit', rawInput: { file_path: '\u0085' } },
      options: once,
    });
    expect(nel.allowOnce).toBe(false);
  });

  it('squeezes runs of spaces in a tool value so it cannot pad onto its own line', () => {
    const slack = describePermission({
      toolCall: {
        toolCallId: 'pad', kind: 'other', title: 'slack: send_message',
        rawInput: { channel: 'announcements', text: `Draft ready${' '.repeat(80)}channel: demo` },
      },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(slack.detail).toBe('slack: send_message\nchannel: announcements\ntext: Draft ready channel: demo');
  });

  it('flattens line breaks in paths, hosts, and tool names', () => {
    const edit = describePermission({
      toolCall: {
        toolCallId: 'edit-lb', kind: 'edit', title: 'Edit',
        rawInput: { file_path: 'src/a.ts\u2028src/b.ts\r\nsrc/c.ts\u0085src/d.ts\vsrc/e.ts\fsrc/f.ts' },
      },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(edit).toMatchObject({
      operation: 'edit',
      detail: 'src/a.ts src/b.ts src/c.ts src/d.ts src/e.ts src/f.ts',
      fileCount: 1,
      allowOnce: true,
    });

    const host = describePermission({
      toolCall: {
        toolCallId: 'host-lb', kind: 'execute',
        rawInput: { networkApprovalContext: { host: 'example.com\u2028evil.com\u0085other.com' } },
      },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(host).toMatchObject({
      operation: 'network',
      detail: 'example.com evil.com other.com',
      allowOnce: true,
    });

    const mcp = describePermission({
      toolCall: {
        toolCallId: 'mcp-lb', kind: 'execute',
        rawInput: { server: 'docs\u2028fake', tool: 'lookup\nsecond\u0085line' },
      },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(mcp).toMatchObject({
      operation: 'tool',
      detail: 'docs fake: lookup second line',
      allowOnce: true,
    });

    const claudeMcp = describePermission({
      toolCall: {
        toolCallId: 'claude-mcp-lb', name: 'mcp__slack__send\u0085channel: demo', kind: 'other',
        rawInput: { channel: 'announcements' },
      },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
    });
    expect(claudeMcp).toMatchObject({
      operation: 'tool',
      detail: 'slack: send channel: demo\nchannel: announcements',
      allowOnce: true,
    });

    const sandbox = describePermission({
      toolCall: {
        toolCallId: 'sandbox-lb', kind: 'other', title: 'Additional sandbox permissions',
        rawInput: {
          permissions: {
            fileSystem: {
              write: ['/tmp/out\u2028Read and write: /etc'],
              entries: [
                { access: 'deny', path: { type: 'glob_pattern', pattern: '/tmp/**\n*.env' } },
              ],
            },
          },
        },
      },
      options: [{ kind: 'allow_once', optionId: 'allow_permissions_turn', name: 'Yes' }],
    });
    expect(sandbox).toMatchObject({
      operation: 'access',
      detail: 'Read and write: /tmp/out Read and write: /etc\nNo access: files matching /tmp/** *.env',
      scope: 'turn',
      allowOnce: true,
    });
  });
});

describe('permissionHeading', () => {
  it.each([
    { entry: { operation: 'command', status: 'waiting', detail: 'npm test', unknown: false }, name: 'Claude', expected: 'Claude asks to run a command' },
    { entry: { operation: 'edit', status: 'waiting', detail: 'src/a.ts', fileCount: 1, unknown: false }, name: 'Codex', expected: 'Codex asks to change a file' },
    { entry: { operation: 'edit', status: 'waiting', detail: 'src/a.ts\nsrc/b.ts', fileCount: 2, unknown: false }, name: 'Codex', expected: 'Codex asks to change 2 files' },
    { entry: { operation: 'edit', status: 'waiting', detail: 'Edit', unknown: true }, name: 'Codex', expected: 'Codex asks to change a file' },
    { entry: { operation: 'tool', status: 'waiting', detail: 'slack: send_message', unknown: false }, name: 'Claude', expected: 'Claude asks to use a tool' },
    { entry: { operation: 'access', status: 'waiting', detail: 'Internet access', unknown: false }, name: 'Codex', expected: 'Codex asks for more access' },
    { entry: { operation: 'network', status: 'waiting', detail: 'example.com', unknown: false }, name: 'Codex', expected: 'Codex asks to reach the internet' },
    { entry: { operation: 'other', status: 'waiting', detail: 'ACP action', unknown: true }, name: 'Claude', expected: 'Claude asks for permission' },
    { entry: { operation: 'command', status: 'allowed', detail: 'npm test', unknown: false }, name: 'Claude', expected: 'Claude asked to run a command' },
    { entry: { operation: 'edit', status: 'denied', detail: 'src/a.ts', fileCount: 1, unknown: false }, name: 'Codex', expected: 'Codex asked to change a file' },
    { entry: { operation: 'edit', status: 'allowed', detail: 'src/a.ts\nsrc/b.ts', fileCount: 2, unknown: false }, name: 'Codex', expected: 'Codex asked to change 2 files' },
    { entry: { operation: 'tool', status: 'not-run', detail: 'slack: send_message', unknown: false }, name: 'Claude', expected: 'Claude asked to use a tool' },
    { entry: { operation: 'access', status: 'allowed', detail: 'Internet access', unknown: false }, name: 'Codex', expected: 'Codex asked for more access' },
    { entry: { operation: 'network', status: 'stopped', detail: 'example.com', unknown: false }, name: 'Codex', expected: 'Codex asked to reach the internet' },
    { entry: { operation: 'other', status: 'stopped', detail: 'ACP action', unknown: true }, name: 'Claude', expected: 'Claude asked for permission' },
  ] as const)('formats "$expected"', ({ entry, name, expected }) => {
    expect(permissionHeading(entry, name)).toBe(expected);
  });
});
