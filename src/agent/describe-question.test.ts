import { describe, expect, it } from 'vitest';
import {
  describeQuestion,
  formatQuestionAnswer,
  MAX_QUESTION_STRING_LENGTH,
  validateQuestionAnswer,
  type QuestionElicitationInput,
} from './describe-question.js';

type FormRequest = QuestionElicitationInput;

describe('describeQuestion', () => {
  it('parses a single-choice oneOf schema with labels and descriptions', () => {
    const req: FormRequest = {
      message: 'Which storage backend should we use?',
      requestedSchema: {
        type: 'object',
        properties: {
          storage: {
            type: 'string',
            title: 'Storage',
            default: 'sqlite',
            oneOf: [
              { const: 'sqlite', title: 'SQLite', description: 'Local file' },
              { const: 'postgres', title: 'PostgreSQL', description: 'Server database' },
            ],
          },
        },
        required: ['storage'],
      },
    };
    expect(describeQuestion(req)).toEqual({
      message: 'Which storage backend should we use?',
      answerable: true,
      fields: [{
        key: 'storage',
        kind: 'choice',
        title: 'Storage',
        required: true,
        defaultValue: 'sqlite',
        choices: [
          { value: 'sqlite', label: 'SQLite', description: 'Local file' },
          { value: 'postgres', label: 'PostgreSQL', description: 'Server database' },
        ],
      }],
    });
  });

  it('parses untitled string enum, legacy enumNames, and array enum schemas', () => {
    const req: FormRequest = {
      message: 'Choose options',
      requestedSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['fast', 'safe'], enumNames: ['Fast mode', 'Safe mode'] },
          tags: {
            type: 'array',
            title: 'Tags',
            items: { type: 'string', enum: ['a', 'b'], enumNames: ['Alpha', 'Beta'] },
            minItems: 1,
            maxItems: 2,
          },
        },
        required: ['mode'],
      },
    };
    const described = describeQuestion(req);
    expect(described.answerable).toBe(true);
    expect(described.fields).toEqual([
      {
        key: 'mode',
        kind: 'choice',
        required: true,
        choices: [{ value: 'fast', label: 'Fast mode' }, { value: 'safe', label: 'Safe mode' }],
      },
      {
        key: 'tags',
        kind: 'multi-choice',
        title: 'Tags',
        required: false,
        minItems: 1,
        maxItems: 2,
        choices: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }],
      },
    ]);
  });

  it('does not attach customAnswerFor when the target choice field is required', () => {
    const req: FormRequest = {
      message: 'Pick one',
      requestedSchema: {
        type: 'object',
        properties: {
          question_0: { type: 'string', oneOf: [{ const: 'a', title: 'Option A' }] },
          question_0_custom: { type: 'string', title: 'Other' },
        },
        required: ['question_0'],
      },
    };
    const described = describeQuestion(req);
    expect(described.answerable).toBe(true);
    expect(described.fields[0].required).toBe(true);
    expect(described.fields[1].customAnswerFor).toBeUndefined();
  });

  it('parses Claude AskUserQuestion single-select with non-AIR and AIR custom-answer metadata', () => {
    // Shape emitted by @agentclientprotocol/claude-agent-acp/dist/elicitation.js askUserQuestionsToCreateRequest
    const nonAir: FormRequest = {
      message: 'Which test runner should I configure?',
      requestedSchema: {
        type: 'object',
        properties: {
          question_0: {
            type: 'string',
            title: 'Runner',
            oneOf: [
              { const: 'Vitest', title: 'Vitest', description: 'Fast Vite-native runner' },
              { const: 'Playwright', title: 'Playwright' },
            ],
          },
          question_0_custom: {
            type: 'string',
            title: 'Other',
            description: 'Type your own answer, or add a note to the option you chose above (optional).',
          },
        },
      },
    };
    const parsedNonAir = describeQuestion(nonAir);
    expect(parsedNonAir.answerable).toBe(true);
    expect(parsedNonAir.fields).toHaveLength(2);
    expect(parsedNonAir.fields[0]).toMatchObject({ key: 'question_0', kind: 'choice', required: false });
    expect(parsedNonAir.fields[1]).toMatchObject({
      key: 'question_0_custom',
      kind: 'text',
      title: 'Other',
      required: false,
      customAnswerFor: 'question_0',
    });

    const airMarked: FormRequest = {
      message: 'Pick one',
      _meta: { jetbrains: { air: { version: 1, customAnswerFields: ['free_note'] } } },
      requestedSchema: {
        type: 'object',
        properties: {
          pick: { type: 'string', oneOf: [{ const: 'A', title: 'Option A' }] },
          free_note: {
            type: 'string',
            title: 'Other',
            _meta: {
              _askUserQuestionCustomAnswer: { questionId: 'pick', isCustomAnswer: true },
              jetbrains: { air: { version: 1, customAnswer: { questionId: 'pick', isCustomAnswer: true } } },
            },
          },
        },
      },
    };
    const parsedAir = describeQuestion(airMarked);
    expect(parsedAir.answerable).toBe(true);
    expect(parsedAir.fields[1]).toMatchObject({ key: 'free_note', customAnswerFor: 'pick' });
  });

  it('parses Claude AskUserQuestion multi-select and refusal fallback shapes', () => {
    const multi: FormRequest = {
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
    };
    const parsedMulti = describeQuestion(multi);
    expect(parsedMulti.answerable).toBe(true);
    expect(parsedMulti.fields[0]).toMatchObject({ key: 'question_0', kind: 'multi-choice', title: 'Platforms' });
    expect(parsedMulti.fields[1]).toMatchObject({ key: 'question_0_custom', kind: 'text', customAnswerFor: 'question_0' });

    const refusalFallback: FormRequest = {
      message: 'Model A declined this request. Retry with Model B?',
      requestedSchema: {
        type: 'object',
        properties: {
          choice: {
            type: 'string',
            oneOf: [
              { const: 'retry_fallback', title: 'Retry with Model B', description: 'The session continues on Model B.' },
              { const: 'cancelled', title: 'Keep the refusal', description: 'You can send a new message.' },
            ],
          },
        },
      },
    };
    const parsedRefusal = describeQuestion(refusalFallback);
    expect(parsedRefusal.answerable).toBe(true);
    expect(parsedRefusal.fields).toHaveLength(1);
    expect(parsedRefusal.fields[0].kind).toBe('choice');
  });

  it('parses Codex request_user_input shapes with and without isOther note fields', () => {
    // Shape emitted by @agentclientprotocol/codex-acp/dist/index.js buildUserInputRequest
    const codexWithOther: FormRequest = {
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
              { const: 'None of the above', title: 'None of the above', description: 'Provide a different answer in the note field.' },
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
    };
    const parsed = describeQuestion(codexWithOther);
    expect(parsed.answerable).toBe(true);
    expect(parsed.fields).toHaveLength(2);
    expect(parsed.fields[0]).toMatchObject({
      key: 'q1',
      kind: 'choice',
      title: 'Which database should we migrate first?',
      description: 'Database',
      required: true,
    });
    expect(parsed.fields[1]).toMatchObject({
      key: 'q1_note',
      kind: 'text',
      title: 'Additional answer or note',
      required: false,
    });
    // Codex keeps q1 required and includes "None of the above", so q1_note stays a normal form field.
    expect(parsed.fields[1].customAnswerFor).toBeUndefined();

    const codexFreeText: FormRequest = {
      message: 'Codex needs your input to continue.',
      requestedSchema: {
        type: 'object',
        properties: {
          branch: { title: 'Target branch name', description: 'Git', type: 'string' },
        },
        required: ['branch'],
      },
    };
    expect(describeQuestion(codexFreeText)).toMatchObject({
      answerable: true,
      fields: [{ key: 'branch', kind: 'text', title: 'Target branch name', description: 'Git', required: true }],
    });
  });

  it('parses text, number, integer, and boolean fields with constraints and defaults', () => {
    const req: FormRequest = {
      message: 'Enter settings',
      requestedSchema: {
        type: 'object',
        properties: {
          email: { type: 'string', title: 'Email', format: 'email', minLength: 3, maxLength: 80, default: 'a@b.c' },
          retries: { type: 'integer', title: 'Retries', minimum: 0, maximum: 5, default: 2 },
          ratio: { type: 'number', title: 'Ratio', minimum: 0.1, maximum: 1, default: 0.5 },
          dryRun: { type: 'boolean', title: 'Dry run', default: true },
        },
        required: ['email', 'retries'],
      },
    };
    expect(describeQuestion(req)).toEqual({
      message: 'Enter settings',
      answerable: true,
      fields: [
        { key: 'email', kind: 'text', title: 'Email', format: 'email', minLength: 3, maxLength: 80, defaultValue: 'a@b.c', required: true },
        { key: 'retries', kind: 'integer', title: 'Retries', minimum: 0, maximum: 5, defaultValue: 2, required: true },
        { key: 'ratio', kind: 'number', title: 'Ratio', minimum: 0.1, maximum: 1, defaultValue: 0.5, required: false },
        { key: 'dryRun', kind: 'boolean', title: 'Dry run', defaultValue: true, required: false },
      ],
    });
  });

  it.each([
    ['nested object', { type: 'object', properties: { nested: { type: 'object', properties: { a: { type: 'string' } } } } }],
    ['unknown property type', { type: 'object', properties: { custom: { type: 'custom_widget' } } }],
    ['empty properties', { type: 'object', properties: {} }],
    ['array without enum or anyOf', { type: 'object', properties: { list: { type: 'array', items: { type: 'string' } } } }],
    ['array of objects', { type: 'object', properties: { list: { type: 'array', items: { type: 'object' } } } }],
    ['empty oneOf', { type: 'object', properties: { pick: { type: 'string', oneOf: [] } } }],
    ['top-level allOf', { type: 'object', properties: { a: { type: 'string' } }, allOf: [] }],
    ['required key missing from properties', { type: 'object', properties: { a: { type: 'string' } }, required: ['a', 'missing'] }],
    ['minLength > maxLength', { type: 'object', properties: { a: { type: 'string', minLength: 10, maxLength: 5 } } }],
    ['minLength > MAX_QUESTION_STRING_LENGTH', { type: 'object', properties: { a: { type: 'string', minLength: MAX_QUESTION_STRING_LENGTH + 1 } } }],
    ['minimum > maximum', { type: 'object', properties: { n: { type: 'number', minimum: 5, maximum: 2 } } }],
    ['unsatisfiable integer range', { type: 'object', properties: { n: { type: 'integer', minimum: 1.2, maximum: 1.8 } } }],
    ['minItems > maxItems', { type: 'object', properties: { t: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, minItems: 2, maxItems: 1 } } }],
    ['minItems > choices length', { type: 'object', properties: { t: { type: 'array', items: { type: 'string', enum: ['a'] }, minItems: 2 } } }],
    ['reserved __proto__ property key', { type: 'object', properties: JSON.parse('{"__proto__":{"type":"string"}}') }],
  ])('marks unsupported schema (%s) as not answerable', (_label, schema) => {
    const result = describeQuestion({
      message: 'Provide settings.',
      requestedSchema: schema,
    });
    expect(result).toEqual({
      message: 'Provide settings.',
      fields: [],
      answerable: false,
    });
  });
});

describe('validateQuestionAnswer and formatQuestionAnswer', () => {
  const entry = describeQuestion({
    message: 'Configure the test run',
    requestedSchema: {
      type: 'object',
      properties: {
        branch: { type: 'string', title: 'Branch name', minLength: 2 },
        storage: {
          type: 'string',
          title: 'Storage',
          oneOf: [{ const: 'sqlite', title: 'SQLite' }, { const: 'pg', title: 'PostgreSQL' }],
        },
        targets: {
          type: 'array',
          title: 'Targets',
          items: { anyOf: [{ const: 'linux', title: 'Linux' }, { const: 'macos', title: 'macOS' }] },
        },
        retries: { type: 'integer', title: 'Retries', minimum: 1, maximum: 5 },
        dryRun: { type: 'boolean', title: 'Dry run' },
      },
      required: ['branch', 'storage'],
    },
  });

  it('accepts a valid answer and formats labels and multi-field lines', () => {
    const res = validateQuestionAnswer(entry, {
      branch: 'feat/chat',
      storage: 'pg',
      targets: ['linux', 'macos'],
      retries: 3,
      dryRun: true,
    });
    expect(res).toEqual({
      ok: true,
      content: {
        branch: 'feat/chat',
        storage: 'pg',
        targets: ['linux', 'macos'],
        retries: 3,
        dryRun: true,
      },
    });
    if (!res.ok) throw new Error('expected ok');
    expect(formatQuestionAnswer(entry, res.content)).toBe(
      'Branch name: feat/chat\nStorage: PostgreSQL\nTargets: Linux, macOS\nRetries: 3\nDry run: Yes',
    );
  });

  it('formats single-choice and single-choice-with-Other cleanly without redundant prefix', () => {
    const single = describeQuestion({
      message: 'Pick one',
      requestedSchema: {
        type: 'object',
        properties: {
          storage: { type: 'string', oneOf: [{ const: 'sqlite', title: 'SQLite' }] },
        },
      },
    });
    expect(formatQuestionAnswer(single, { storage: 'sqlite' })).toBe('SQLite');

    const withOther = describeQuestion({
      message: 'Pick runner',
      requestedSchema: {
        type: 'object',
        properties: {
          question_0: { type: 'string', title: 'Runner', oneOf: [{ const: 'Vitest', title: 'Vitest' }] },
          question_0_custom: { type: 'string', title: 'Other' },
        },
      },
    });
    expect(formatQuestionAnswer(withOther, { question_0_custom: 'Node test runner' })).toBe('Node test runner');
    expect(formatQuestionAnswer(withOther, { question_0: 'Vitest' })).toBe('Vitest');
    expect(formatQuestionAnswer(withOther, { question_0: 'Vitest', question_0_custom: 'watch mode' })).toBe(
      'Runner: Vitest\nOther: watch mode',
    );

    const optionalEmptyChoice = describeQuestion({
      message: 'Pick prefix',
      requestedSchema: {
        type: 'object',
        properties: {
          prefix: { type: 'string', oneOf: [{ const: '', title: 'No prefix' }, { const: 'v', title: 'v' }] },
        },
      },
    });
    expect(formatQuestionAnswer(optionalEmptyChoice, { prefix: '' })).toBe('No prefix');
  });

  it('rejects unknown keys, wrong types, invalid choices, missing required, non-integers, and >4000 char strings', () => {
    expect(validateQuestionAnswer(entry, null).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 'sqlite', extra: 'nope' }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { storage: 'sqlite' }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: '   ', storage: 'sqlite' }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 'oracle' }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 123 }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 'sqlite', targets: ['bsd'] }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 'sqlite', retries: 1.5 }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 'sqlite', retries: 9 }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'ab', storage: 'sqlite', dryRun: 'yes' }).ok).toBe(false);
    expect(validateQuestionAnswer(entry, { branch: 'a'.repeat(MAX_QUESTION_STRING_LENGTH + 1), storage: 'sqlite' }).ok).toBe(false);
    expect(validateQuestionAnswer({ answerable: false, fields: [] }, {}).ok).toBe(false);
  });

  it('marks Codex isSecret fields as secret and never exposes their values in formatted summaries', () => {
    const secretSingle = describeQuestion({
      message: 'Codex needs your input to continue.',
      requestedSchema: {
        type: 'object',
        properties: {
          api_token: {
            type: 'string',
            title: 'API token',
            _meta: { codex: { isOther: false, isSecret: true } },
          },
        },
        required: ['api_token'],
      },
    });
    expect(secretSingle.answerable).toBe(true);
    expect(secretSingle.fields[0]).toMatchObject({ key: 'api_token', kind: 'text', secret: true });
    expect(formatQuestionAnswer(secretSingle, { api_token: 'my-secret-key' })).toBe('Answer sent');

    const secretMixed = describeQuestion({
      message: 'Codex needs your input to continue.',
      requestedSchema: {
        type: 'object',
        properties: {
          env: {
            type: 'string',
            title: 'Environment',
            oneOf: [{ const: 'prod', title: 'Production' }],
            _meta: { codex: { isOther: true, isSecret: false } },
          },
          env_note: {
            type: 'string',
            title: 'Secret note',
            _meta: { codex: { questionId: 'env', role: 'user_note', isSecret: true } },
          },
        },
        required: ['env'],
      },
    });
    expect(secretMixed.fields[0].secret).toBeUndefined();
    expect(secretMixed.fields[1].secret).toBe(true);
    const summary = formatQuestionAnswer(secretMixed, { env: 'prod', env_note: 'hidden-note-123' });
    expect(summary).toBe('Environment: Production\nSecret note: Answer sent');
    expect(summary).not.toContain('hidden-note-123');
  });

  it('preserves and enforces pattern and string formats (email, uri, date, date-time)', () => {
    const ruled = describeQuestion({
      message: 'Release settings',
      requestedSchema: {
        type: 'object',
        properties: {
          branch: { type: 'string', title: 'Branch', pattern: '^feat/.+$', minLength: 6 },
          email: { type: 'string', title: 'Email', format: 'email' },
          homepage: { type: 'string', title: 'Homepage', format: 'uri' },
          releaseDate: { type: 'string', title: 'Release date', format: 'date' },
          scheduledAt: { type: 'string', title: 'Scheduled at', format: 'date-time' },
        },
        required: ['branch'],
      },
    });
    expect(ruled.answerable).toBe(true);
    expect(ruled.fields[0]).toMatchObject({ key: 'branch', pattern: '^feat/.+$', minLength: 6 });

    expect(validateQuestionAnswer(ruled, { branch: 'main' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', email: 'not-an-email' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', email: 'a@b..c' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', email: 'dev@<script>.com' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', email: 'dev@-bad-.com' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', email: 'dev@ex/ample.com' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', email: 'dev@example.com\u0000' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', homepage: '/relative/path' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', homepage: 'https://example.com/\u0000' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', homepage: 'https://example.com/\u0007' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', releaseDate: '2026-02-30' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', scheduledAt: '2026-12-14' }).ok).toBe(false);
    expect(validateQuestionAnswer(ruled, { branch: 'feat/ok', scheduledAt: '2026-02-30T10:00:00Z' }).ok).toBe(false);

    expect(validateQuestionAnswer(ruled, {
      branch: 'feat/ok',
      email: 'dev@example.com',
      homepage: 'https://example.com/release',
      releaseDate: '2026-12-14',
      scheduledAt: '2026-12-14T15:30:00Z',
    })).toEqual({
      ok: true,
      content: {
        branch: 'feat/ok',
        email: 'dev@example.com',
        homepage: 'https://example.com/release',
        releaseDate: '2026-12-14',
        scheduledAt: '2026-12-14T15:30:00Z',
      },
    });
    expect(validateQuestionAnswer(ruled, {
      branch: 'feat/ok',
      scheduledAt: '2026-12-14T15:30:00+02:00',
    }).ok).toBe(true);
  });

  it.each([
    ['unknown string format', { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } }],
    ['invalid regex pattern', { type: 'object', properties: { branch: { type: 'string', pattern: '[unclosed' } } }],
    ['numeric exclusiveMinimum', { type: 'object', properties: { n: { type: 'number', exclusiveMinimum: 0 } } }],
    ['numeric exclusiveMaximum', { type: 'object', properties: { n: { type: 'number', exclusiveMaximum: 10 } } }],
    ['numeric multipleOf', { type: 'object', properties: { n: { type: 'integer', multipleOf: 5 } } }],
    ['const rule on field', { type: 'object', properties: { agree: { type: 'boolean', const: true } } }],
    ['pattern on choice field', { type: 'object', properties: { pick: { type: 'string', enum: ['a', 'b'], pattern: '^a$' } } }],
    ['conflicting oneOf and enum on string', { type: 'object', properties: { pick: { type: 'string', oneOf: [{ const: 'a', title: 'A' }, { const: 'b', title: 'B' }], enum: ['a'] } } }],
    ['array items with non-string type and anyOf', { type: 'object', properties: { tags: { type: 'array', items: { type: 'integer', anyOf: [{ const: 'a', title: 'A' }] } } } }],
    ['array items with conflicting anyOf and enum', { type: 'object', properties: { tags: { type: 'array', items: { anyOf: [{ const: 'a', title: 'A' }, { const: 'b', title: 'B' }], enum: ['a'] } } } }],
    ['required string with maxLength 0', { type: 'object', properties: { name: { type: 'string', maxLength: 0 } }, required: ['name'] }],
    ['required multi-choice with maxItems 0', { type: 'object', properties: { tags: { type: 'array', items: { type: 'string', enum: ['a'] }, maxItems: 0 } }, required: ['tags'] }],
    ['non-array required field', { type: 'object', properties: { name: { type: 'string' } }, required: 'name' }],
    ['non-string item in required array', { type: 'object', properties: { name: { type: 'string' } }, required: ['name', 123] }],
  ])('marks schema with unenforced rule (%s) as not answerable', (_label, schema) => {
    expect(describeQuestion({ message: 'Restricted form', requestedSchema: schema })).toEqual({
      message: 'Restricted form',
      fields: [],
      answerable: false,
    });
  });
});
