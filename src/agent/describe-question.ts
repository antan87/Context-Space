import type * as acp from '@agentclientprotocol/sdk/unstable';
import {
  isValidQuestionFormat,
  isValidQuestionPattern,
  matchesQuestionPattern,
  questionFormatError,
  type ConversationQuestion,
  type ConversationQuestionChoice,
  type ConversationQuestionField,
} from './conversation-types.js';

export const MAX_QUESTION_STRING_LENGTH = 4_000;

const STRING_FORMATS = new Set<NonNullable<ConversationQuestionField['format']>>([
  'email', 'uri', 'date', 'date-time',
]);

const UNSUPPORTED_OBJECT_RULES = [
  '$ref', 'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else',
  'dependentRequired', 'dependentSchemas', 'dependencies',
  'minProperties', 'maxProperties', 'patternProperties', 'propertyNames',
];

const UNSUPPORTED_PROP_RULES = [
  '$ref', 'allOf', 'not', 'if', 'then', 'else', 'const',
  'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'contentEncoding', 'contentMediaType',
  'contains', 'prefixItems', 'minContains', 'maxContains',
  'dependentRequired', 'dependentSchemas',
];

function hasAnyRule(raw: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => raw[key] !== undefined && raw[key] !== null);
}

function isSecretMeta(meta: unknown): boolean {
  if (!isPlainObject(meta)) return false;
  const codex = meta.codex;
  return isPlainObject(codex) && codex.isSecret === true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseEnumOptions(raw: unknown): ConversationQuestionChoice[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const seen = new Set<string>();
  const choices: ConversationQuestionChoice[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || typeof item.const !== 'string') return null;
    if (seen.has(item.const)) continue;
    seen.add(item.const);
    const label = nonEmptyString(item.title) ?? item.const;
    const description = nonEmptyString(item.description);
    choices.push({
      value: item.const,
      label,
      ...(description ? { description } : {}),
    });
  }
  return choices.length > 0 ? choices : null;
}

const UNSAFE_PROPERTY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseStringEnum(raw: unknown, rawNames?: unknown): ConversationQuestionChoice[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const names = Array.isArray(rawNames) ? rawNames : undefined;
  const seen = new Set<string>();
  const choices: ConversationQuestionChoice[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string') return null;
    if (seen.has(item)) continue;
    seen.add(item);
    const label = names ? (nonEmptyString(names[i]) ?? item) : item;
    choices.push({ value: item, label });
  }
  return choices.length > 0 ? choices : null;
}

function parsePropertyField(key: string, raw: unknown, required: boolean): ConversationQuestionField | null {
  if (!isPlainObject(raw)) return null;
  if (hasAnyRule(raw, UNSUPPORTED_PROP_RULES)) return null;

  const title = nonEmptyString(raw.title);
  const description = nonEmptyString(raw.description);
  const secret = isSecretMeta(raw._meta);
  const base = {
    key,
    required,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(secret ? { secret: true } : {}),
  };

  if (raw.type === 'string') {
    if ('anyOf' in raw && raw.anyOf != null) return null;
    if (raw.oneOf != null && raw.enum != null) return null;
    if (raw.oneOf != null) {
      if (raw.pattern != null || raw.format != null || raw.minLength != null || raw.maxLength != null) return null;
      const choices = parseEnumOptions(raw.oneOf);
      if (!choices) return null;
      const defaultValue = !secret && typeof raw.default === 'string' && choices.some((c) => c.value === raw.default)
        ? raw.default
        : undefined;
      return {
        ...base,
        kind: 'choice',
        choices,
        ...(defaultValue !== undefined ? { defaultValue } : {}),
      };
    }
    if (raw.enum != null) {
      if (raw.pattern != null || raw.format != null || raw.minLength != null || raw.maxLength != null) return null;
      const choices = parseStringEnum(raw.enum, raw.enumNames);
      if (!choices) return null;
      const defaultValue = !secret && typeof raw.default === 'string' && choices.some((c) => c.value === raw.default)
        ? raw.default
        : undefined;
      return {
        ...base,
        kind: 'choice',
        choices,
        ...(defaultValue !== undefined ? { defaultValue } : {}),
      };
    }
    if (raw.minLength != null && nonNegativeInt(raw.minLength) === undefined) return null;
    if (raw.maxLength != null && nonNegativeInt(raw.maxLength) === undefined) return null;
    const minLength = nonNegativeInt(raw.minLength);
    const maxLength = nonNegativeInt(raw.maxLength);
    if (required && maxLength === 0) return null;
    if (minLength !== undefined) {
      if (minLength > MAX_QUESTION_STRING_LENGTH) return null;
      if (maxLength !== undefined && minLength > maxLength) return null;
    }
    let format: ConversationQuestionField['format'];
    if (raw.format != null) {
      if (typeof raw.format !== 'string' || !STRING_FORMATS.has(raw.format as NonNullable<ConversationQuestionField['format']>)) {
        return null;
      }
      format = raw.format as NonNullable<ConversationQuestionField['format']>;
    }
    let pattern: string | undefined;
    if (raw.pattern != null) {
      if (typeof raw.pattern !== 'string' || !isValidQuestionPattern(raw.pattern)) return null;
      pattern = raw.pattern;
    }
    const defaultValue = !secret && typeof raw.default === 'string' ? raw.default : undefined;
    return {
      ...base,
      kind: 'text',
      ...(minLength !== undefined ? { minLength } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      ...(pattern !== undefined ? { pattern } : {}),
      ...(format ? { format } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    };
  }

  if (raw.type === 'array') {
    if ('oneOf' in raw && raw.oneOf != null) return null;
    if ('anyOf' in raw && raw.anyOf != null) return null;
    if (raw.enum != null) return null;
    const items = raw.items;
    if (!isPlainObject(items)) return null;
    if (hasAnyRule(items, UNSUPPORTED_PROP_RULES)) return null;
    if (items.pattern != null || items.format != null || items.minLength != null || items.maxLength != null) return null;
    if (items.type !== undefined && items.type !== 'string') return null;
    const combinatorCount = [items.anyOf, items.oneOf, items.enum].filter((entry) => entry != null).length;
    if (combinatorCount !== 1) return null;
    let choices: ConversationQuestionChoice[] | null = null;
    if (items.anyOf != null) {
      choices = parseEnumOptions(items.anyOf);
    } else if (items.oneOf != null) {
      choices = parseEnumOptions(items.oneOf);
    } else if (items.enum != null) {
      choices = parseStringEnum(items.enum, items.enumNames);
    }
    if (!choices) return null;
    const allowed = new Set(choices.map((c) => c.value));
    if (raw.minItems != null && nonNegativeInt(raw.minItems) === undefined) return null;
    if (raw.maxItems != null && nonNegativeInt(raw.maxItems) === undefined) return null;
    const minItems = nonNegativeInt(raw.minItems);
    const maxItems = nonNegativeInt(raw.maxItems);
    if (required && maxItems === 0) return null;
    if (minItems !== undefined) {
      if (minItems > choices.length) return null;
      if (maxItems !== undefined && minItems > maxItems) return null;
    }
    const defaultValue = !secret && Array.isArray(raw.default)
      && raw.default.every((item): item is string => typeof item === 'string' && allowed.has(item))
      ? [...new Set(raw.default)]
      : undefined;
    return {
      ...base,
      kind: 'multi-choice',
      choices,
      ...(minItems !== undefined ? { minItems } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    };
  }

  if (raw.type === 'number' || raw.type === 'integer') {
    if ('oneOf' in raw && raw.oneOf != null) return null;
    if ('anyOf' in raw && raw.anyOf != null) return null;
    if (raw.enum != null) return null;
    if (raw.minimum != null && finiteNumber(raw.minimum) === undefined) return null;
    if (raw.maximum != null && finiteNumber(raw.maximum) === undefined) return null;
    const minimum = finiteNumber(raw.minimum);
    const maximum = finiteNumber(raw.maximum);
    if (minimum !== undefined && maximum !== undefined) {
      if (raw.type === 'integer' ? Math.ceil(minimum) > Math.floor(maximum) : minimum > maximum) {
        return null;
      }
    }
    const rawDefault = finiteNumber(raw.default);
    const defaultValue = !secret && rawDefault !== undefined && (raw.type === 'number' || Number.isInteger(rawDefault))
      ? rawDefault
      : undefined;
    return {
      ...base,
      kind: raw.type,
      ...(minimum !== undefined ? { minimum } : {}),
      ...(maximum !== undefined ? { maximum } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    };
  }

  if (raw.type === 'boolean') {
    if ('oneOf' in raw && raw.oneOf != null) return null;
    if ('anyOf' in raw && raw.anyOf != null) return null;
    if (raw.enum != null) return null;
    const defaultValue = !secret && typeof raw.default === 'boolean' ? raw.default : undefined;
    return {
      ...base,
      kind: 'boolean',
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    };
  }

  return null;
}

function readAirMeta(meta: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(meta)) return undefined;
  const jetbrains = meta.jetbrains;
  if (!isPlainObject(jetbrains)) return undefined;
  const air = jetbrains.air;
  return isPlainObject(air) ? air : undefined;
}

function customAnswerTarget(
  key: string,
  rawProp: Record<string, unknown>,
  requestCustomFields: Set<string>,
  fields: ConversationQuestionField[],
  index: number,
): string | undefined {
  const isOptionalChoiceField = (candidateKey: string) => fields.some(
    (f) => f.key === candidateKey && !f.required && (f.kind === 'choice' || f.kind === 'multi-choice'),
  );
  const meta = isPlainObject(rawProp._meta) ? rawProp._meta : undefined;
  const airMeta = readAirMeta(meta);
  for (const marker of [airMeta?.customAnswer, meta?._askUserQuestionCustomAnswer]) {
    if (isPlainObject(marker) && marker.isCustomAnswer === true && typeof marker.questionId === 'string') {
      if (isOptionalChoiceField(marker.questionId)) return marker.questionId;
    }
  }
  if (requestCustomFields.has(key) && index > 0) {
    const previous = fields[index - 1];
    if (previous && !previous.required && (previous.kind === 'choice' || previous.kind === 'multi-choice')) return previous.key;
  }
  // Claude's claude-agent-acp emits question_<n> + question_<n>_custom for non-AIR clients too.
  const match = /^(question_\d+)_custom$/.exec(key);
  if (match && isOptionalChoiceField(match[1])) return match[1];
  return undefined;
}

export type QuestionElicitationInput = {
  message?: unknown;
  requestedSchema?: unknown;
  _meta?: Record<string, unknown> | null;
};

export function describeQuestion(
  request: QuestionElicitationInput,
): Pick<ConversationQuestion, 'message' | 'fields' | 'answerable'> {
  const message = nonEmptyString(request.message) ?? 'The agent asked a question.';
  const schema = request.requestedSchema as unknown;
  if (!isPlainObject(schema)) return { message, fields: [], answerable: false };
  if (schema.type !== undefined && schema.type !== 'object') return { message, fields: [], answerable: false };
  if (hasAnyRule(schema, UNSUPPORTED_OBJECT_RULES)) {
    return { message, fields: [], answerable: false };
  }
  if (!isPlainObject(schema.properties)) return { message, fields: [], answerable: false };

  const entries = Object.entries(schema.properties);
  if (entries.length === 0) return { message, fields: [], answerable: false };

  const propertyKeys = new Set(entries.map(([key]) => key));
  for (const key of propertyKeys) {
    if (UNSAFE_PROPERTY_KEYS.has(key)) return { message, fields: [], answerable: false };
  }

  const requiredSet = new Set<string>();
  if (schema.required != null) {
    if (!Array.isArray(schema.required)) return { message, fields: [], answerable: false };
    for (const item of schema.required) {
      if (typeof item !== 'string' || !propertyKeys.has(item)) {
        return { message, fields: [], answerable: false };
      }
      requiredSet.add(item);
    }
  }

  const fields: ConversationQuestionField[] = [];
  const rawProps = new Map<string, Record<string, unknown>>();
  for (const [key, rawProp] of entries) {
    const parsed = parsePropertyField(key, rawProp, requiredSet.has(key));
    if (!parsed) return { message, fields: [], answerable: false };
    fields.push(parsed);
    rawProps.set(key, rawProp as Record<string, unknown>);
  }

  const requestAir = readAirMeta(request._meta);
  const requestCustomFields = new Set(
    Array.isArray(requestAir?.customAnswerFields)
      ? requestAir.customAnswerFields.filter((item): item is string => typeof item === 'string')
      : [],
  );

  fields.forEach((field, index) => {
    if (field.kind !== 'text' || field.required) return;
    const target = customAnswerTarget(field.key, rawProps.get(field.key)!, requestCustomFields, fields, index);
    if (target) field.customAnswerFor = target;
  });

  return { message, fields, answerable: true };
}

export function validateQuestionAnswer(
  entry: Pick<ConversationQuestion, 'fields' | 'answerable'>,
  rawContent: unknown,
): { ok: true; content: Record<string, acp.ElicitationContentValue> } | { ok: false; error: string; field?: string } {
  if (!entry.answerable) {
    return { ok: false, error: 'This question cannot be answered here.' };
  }
  if (!isPlainObject(rawContent)) {
    return { ok: false, error: 'Provide an answer object.' };
  }

  const fieldByKey = new Map(entry.fields.map((field) => [field.key, field]));
  for (const key of Object.keys(rawContent)) {
    if (!fieldByKey.has(key)) {
      return { ok: false, error: `Unknown answer field: ${key}.` };
    }
  }

  const cleaned: Record<string, acp.ElicitationContentValue> = {};
  for (const field of entry.fields) {
    const label = field.title ?? field.key;
    const hasValue = Object.prototype.hasOwnProperty.call(rawContent, field.key) && rawContent[field.key] !== undefined;
    if (!hasValue) {
      if (field.required) return { ok: false, error: `Missing required field: ${label}.`, field: field.key };
      continue;
    }

    const value = rawContent[field.key];
    if (field.kind === 'choice') {
      if (typeof value !== 'string') return { ok: false, error: `${label} must be a string.`, field: field.key };
      if (value.length > MAX_QUESTION_STRING_LENGTH) {
        return { ok: false, error: `${label} must be at most ${MAX_QUESTION_STRING_LENGTH} characters.`, field: field.key };
      }
      if (!field.choices?.some((choice) => choice.value === value)) {
        return { ok: false, error: `${label} must be one of the offered choices.`, field: field.key };
      }
      cleaned[field.key] = value;
      continue;
    }

    if (field.kind === 'multi-choice') {
      if (!Array.isArray(value)) return { ok: false, error: `${label} must be a list of choices.`, field: field.key };
      const allowed = new Set(field.choices?.map((choice) => choice.value) ?? []);
      const seen = new Set<string>();
      const items: string[] = [];
      for (const item of value) {
        if (typeof item !== 'string') return { ok: false, error: `${label} items must be strings.`, field: field.key };
        if (item.length > MAX_QUESTION_STRING_LENGTH) {
          return { ok: false, error: `${label} items must be at most ${MAX_QUESTION_STRING_LENGTH} characters.`, field: field.key };
        }
        if (!allowed.has(item)) return { ok: false, error: `${label} contains an unknown choice.`, field: field.key };
        if (!seen.has(item)) {
          seen.add(item);
          items.push(item);
        }
      }
      if (field.required && items.length === 0) {
        return { ok: false, error: `Select at least one option for ${label}.`, field: field.key };
      }
      if (field.minItems !== undefined && items.length < field.minItems) {
        return { ok: false, error: `Select at least ${field.minItems} option(s) for ${label}.`, field: field.key };
      }
      if (field.maxItems !== undefined && items.length > field.maxItems) {
        return { ok: false, error: `Select at most ${field.maxItems} option(s) for ${label}.`, field: field.key };
      }
      cleaned[field.key] = items;
      continue;
    }

    if (field.kind === 'text') {
      if (typeof value !== 'string') return { ok: false, error: `${label} must be text.`, field: field.key };
      const maxLen = field.maxLength !== undefined
        ? Math.min(MAX_QUESTION_STRING_LENGTH, field.maxLength)
        : MAX_QUESTION_STRING_LENGTH;
      if (value.length > maxLen) {
        return { ok: false, error: `${label} must be at most ${maxLen} characters.`, field: field.key };
      }
      if (field.required && value.trim().length === 0) {
        return { ok: false, error: `${label} is required.`, field: field.key };
      }
      if (field.minLength !== undefined && value.length < field.minLength) {
        return { ok: false, error: `${label} must be at least ${field.minLength} characters.`, field: field.key };
      }
      if (field.format && !isValidQuestionFormat(field.format, value)) {
        return { ok: false, error: questionFormatError(field.format), field: field.key };
      }
      if (field.pattern !== undefined && !matchesQuestionPattern(field.pattern, value)) {
        return { ok: false, error: `${label} does not match the required format.`, field: field.key };
      }
      cleaned[field.key] = value;
      continue;
    }

    if (field.kind === 'number' || field.kind === 'integer') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, error: `${label} must be a number.`, field: field.key };
      }
      if (field.kind === 'integer' && !Number.isInteger(value)) {
        return { ok: false, error: `${label} must be a whole number.`, field: field.key };
      }
      if (field.minimum !== undefined && value < field.minimum) {
        return { ok: false, error: `${label} must be at least ${field.minimum}.`, field: field.key };
      }
      if (field.maximum !== undefined && value > field.maximum) {
        return { ok: false, error: `${label} must be at most ${field.maximum}.`, field: field.key };
      }
      cleaned[field.key] = value;
      continue;
    }

    if (field.kind === 'boolean') {
      if (typeof value !== 'boolean') return { ok: false, error: `${label} must be yes or no.`, field: field.key };
      cleaned[field.key] = value;
    }
  }

  return { ok: true, content: cleaned };
}

function displayValue(field: ConversationQuestionField, value: acp.ElicitationContentValue): string {
  if (field.secret) return 'Answer sent';
  if (field.kind === 'choice' && typeof value === 'string') {
    return field.choices?.find((choice) => choice.value === value)?.label ?? value;
  }
  if (field.kind === 'multi-choice' && Array.isArray(value)) {
    const labels = value.map((item) => field.choices?.find((choice) => choice.value === item)?.label ?? item);
    return labels.length > 0 ? labels.join(', ') : 'None';
  }
  if (field.kind === 'boolean' && typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  return String(value);
}

export function formatQuestionAnswer(
  entry: Pick<ConversationQuestion, 'fields'>,
  content: Record<string, acp.ElicitationContentValue>,
): string {
  const answered: [ConversationQuestionField, acp.ElicitationContentValue][] = [];
  for (const field of entry.fields) {
    if (!Object.prototype.hasOwnProperty.call(content, field.key)) continue;
    const value = content[field.key];
    if (value === undefined) continue;
    if (
      !field.required
      && ((field.kind === 'text' && typeof value === 'string' && value.trim() === '')
        || (Array.isArray(value) && value.length === 0))
    ) {
      continue;
    }
    answered.push([field, value]);
  }
  if (answered.length === 0) return 'Answered';

  const singlePromptPair = entry.fields.length === 2
    && entry.fields[0].kind === 'choice'
    && entry.fields[1].customAnswerFor === entry.fields[0].key;
  if (answered.length === 1 && (entry.fields.length === 1 || singlePromptPair)) {
    const [field, value] = answered[0];
    return displayValue(field, value);
  }
  return answered
    .map(([field, value]) => `${field.title ?? field.key}: ${displayValue(field, value)}`)
    .join('\n');
}
