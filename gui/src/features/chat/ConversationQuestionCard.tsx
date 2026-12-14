import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  isValidQuestionFormat,
  matchesQuestionPattern,
  questionFormatError,
  questionHeading,
  type ConversationAgent,
  type ConversationQuestion,
  type ConversationQuestionField,
} from '../../../../src/agent/conversation-types.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { Button, Checkbox, Input, Label, Radio, RadioGroup } from '../../design/index.js';

const MAX_STRING_LENGTH = 4_000;

type FieldValues = Record<string, string | boolean | string[] | undefined>;
export type QuestionAnswerContent = Record<string, string | number | boolean | string[]>;
export type QuestionAnswerResult = { ok: true } | { ok: false; error: string; field?: string };

function rfc3339ToLocalInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  const base = `${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return date.getSeconds() ? `${base}:${pad(date.getSeconds())}` : base;
}

function localDateTimeToRfc3339(raw: string): string | null {
  if (isValidQuestionFormat('date-time', raw)) return raw;
  const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(raw);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = '00', frac] = match;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (
    date.getFullYear() !== Number(y)
    || date.getMonth() !== Number(mo) - 1
    || date.getDate() !== Number(d)
    || date.getHours() !== Number(h)
    || date.getMinutes() !== Number(mi)
    || date.getSeconds() !== Number(s)
  ) {
    return null;
  }
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${frac ? `.${frac}` : ''}${sign}${oh}:${om}`;
}

function initialFieldValues(fields: ConversationQuestionField[]): FieldValues {
  const values: FieldValues = {};
  for (const field of fields) {
    if (field.secret) {
      values[field.key] = '';
    } else if (field.kind === 'multi-choice') {
      values[field.key] = Array.isArray(field.defaultValue) ? [...field.defaultValue] : [];
    } else if (field.kind === 'boolean') {
      values[field.key] = typeof field.defaultValue === 'boolean' ? field.defaultValue : false;
    } else if (field.kind === 'number' || field.kind === 'integer') {
      values[field.key] = typeof field.defaultValue === 'number' ? String(field.defaultValue) : '';
    } else if (field.kind === 'choice') {
      values[field.key] = typeof field.defaultValue === 'string' ? field.defaultValue : undefined;
    } else {
      const def = typeof field.defaultValue === 'string' ? field.defaultValue : '';
      values[field.key] = field.format === 'date-time' && def ? rfc3339ToLocalInput(def) : def;
    }
  }
  return values;
}

function inputTypeFor(field: ConversationQuestionField): 'text' | 'password' | 'email' | 'url' | 'date' | 'datetime-local' {
  if (field.secret) return 'password';
  if (field.format === 'email') return 'email';
  if (field.format === 'uri') return 'url';
  if (field.format === 'date') return 'date';
  if (field.format === 'date-time') return 'datetime-local';
  return 'text';
}

function validateTextValue(
  field: ConversationQuestionField,
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = field.format === 'date-time' ? (localDateTimeToRfc3339(raw) ?? raw) : raw;
  const maxLen = field.maxLength !== undefined
    ? Math.min(MAX_STRING_LENGTH, field.maxLength)
    : MAX_STRING_LENGTH;
  if (field.minLength !== undefined && value.length < field.minLength) {
    return { ok: false, error: `Enter at least ${field.minLength} characters.` };
  }
  if (value.length > maxLen) {
    return { ok: false, error: `Use at most ${maxLen} characters.` };
  }
  if (field.format && !isValidQuestionFormat(field.format, value)) {
    return { ok: false, error: questionFormatError(field.format) };
  }
  if (field.pattern !== undefined && !matchesQuestionPattern(field.pattern, value)) {
    return { ok: false, error: 'Does not match the required format.' };
  }
  return { ok: true, value };
}

export function ConversationQuestionCard({ entry, agent, name, disabled, onAnswer }: {
  entry: ConversationQuestion;
  agent: ConversationAgent;
  name: string;
  disabled: boolean;
  onAnswer: (decision: 'accept' | 'decline', content?: QuestionAnswerContent) => Promise<QuestionAnswerResult>;
}) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const answering = useRef(false);
  const [pending, setPending] = useState(false);
  // A refused answer re-enables the controls on the next render; focus the field only then.
  const focusAfterRender = useRef<string | null>(null);
  useEffect(() => {
    if (pending || !focusAfterRender.current) return;
    document.getElementById(focusAfterRender.current)?.focus();
    focusAfterRender.current = null;
  });
  const [values, setValues] = useState<FieldValues>(() => initialFieldValues(entry.fields));
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function sendDecision(decision: 'accept' | 'decline', content?: QuestionAnswerContent) {
    if (disabled || answering.current || entry.status !== 'waiting') return;
    answering.current = true;
    setPending(true);
    // Keep controls disabled until the stream settles the question.
    const result = await onAnswer(decision, content);
    if (result.ok) {
      if (entry.fields.some((field) => field.secret)) {
        setValues((current) => {
          const next = { ...current };
          for (const field of entry.fields) {
            if (field.secret) next[field.key] = '';
          }
          return next;
        });
      }
      return;
    }
    answering.current = false;
    setPending(false);
    if (result.field) {
      setErrors({ [result.field]: result.error });
      focusAfterRender.current = focusTargetId(result.field);
    }
  }

  function setFieldValue(key: string, value: string | boolean | string[] | undefined) {
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function stringValue(key: string): string {
    const val = values[key];
    return typeof val === 'string' ? val : '';
  }

  function choiceValue(key: string): string | undefined {
    const val = values[key];
    return typeof val === 'string' ? val : undefined;
  }

  function arrayValue(key: string): string[] {
    const val = values[key];
    return Array.isArray(val) ? val : [];
  }

  const fieldId = (key: string) => `${baseId}-field-${key}`;
  const descId = (key: string) => `${baseId}-desc-${key}`;
  const errId = (key: string) => `${baseId}-err-${key}`;
  const focusTargetId = (key: string) => {
    const field = entry.fields.find((candidate) => candidate.key === key);
    return field && (field.kind === 'choice' || field.kind === 'multi-choice') && field.choices?.[0]
      ? `${fieldId(key)}-opt-0`
      : fieldId(key);
  };

  const singleChoice = entry.answerable
    && entry.fields.length === 1
    && entry.fields[0].kind === 'choice';

  const singleChoiceWithOther = entry.answerable
    && entry.fields.length === 2
    && entry.fields[0].kind === 'choice'
    && entry.fields[1].kind === 'text'
    && entry.fields[1].customAnswerFor === entry.fields[0].key;

  const singleTextOnly = entry.answerable
    && entry.fields.length === 1
    && (entry.fields[0].kind === 'text' || entry.fields[0].kind === 'number' || entry.fields[0].kind === 'integer');

  function handleTextKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    if (!singleTextOnly) {
      event.preventDefault();
      return;
    }
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    const content: QuestionAnswerContent = {};
    let firstInvalidId: string | null = null;

    const recordError = (field: ConversationQuestionField, message: string, targetId?: string) => {
      nextErrors[field.key] = message;
      if (!firstInvalidId) firstInvalidId = targetId ?? fieldId(field.key);
    };

    if (singleChoiceWithOther) {
      const choiceField = entry.fields[0];
      const otherField = entry.fields[1];
      const selected = choiceValue(choiceField.key);
      const trimmedOther = stringValue(otherField.key).trim();
      if (selected === undefined && !trimmedOther) {
        recordError(otherField, 'Choose an option above or type an answer.');
      } else {
        if (selected !== undefined) content[choiceField.key] = selected;
        if (trimmedOther) {
          const checked = validateTextValue(otherField, trimmedOther);
          if (!checked.ok) recordError(otherField, checked.error);
          else content[otherField.key] = checked.value;
        }
      }
      if (Object.keys(nextErrors).length > 0) {
        setErrors(nextErrors);
        if (firstInvalidId) document.getElementById(firstInvalidId)?.focus();
        return;
      }
      void sendDecision('accept', content);
      return;
    }

    for (const field of entry.fields) {
      const label = field.title ?? field.key;
      const value = values[field.key];

      if (field.kind === 'text') {
        const raw = typeof value === 'string' ? value : '';
        if (!raw.trim()) {
          if (field.format === 'date' || field.format === 'date-time') {
            const input = document.getElementById(fieldId(field.key)) as HTMLInputElement | null;
            if (input?.validity?.badInput) {
              recordError(field, questionFormatError(field.format));
              continue;
            }
          }
          if (field.required) recordError(field, `Enter ${label}.`);
          continue;
        }
        const checked = validateTextValue(field, raw);
        if (!checked.ok) {
          recordError(field, checked.error);
          continue;
        }
        content[field.key] = checked.value;
        continue;
      }

      if (field.kind === 'number' || field.kind === 'integer') {
        const raw = typeof value === 'string' ? value.trim() : '';
        if (!raw) {
          if (field.required) recordError(field, `Enter ${label}.`);
          continue;
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          recordError(field, 'Enter a valid number.');
          continue;
        }
        if (field.kind === 'integer' && !Number.isInteger(parsed)) {
          recordError(field, 'Enter a whole number.');
          continue;
        }
        if (field.minimum !== undefined && parsed < field.minimum) {
          recordError(field, `Enter at least ${field.minimum}.`);
          continue;
        }
        if (field.maximum !== undefined && parsed > field.maximum) {
          recordError(field, `Enter at most ${field.maximum}.`);
          continue;
        }
        content[field.key] = parsed;
        continue;
      }

      if (field.kind === 'choice') {
        const selected = typeof value === 'string' ? value : undefined;
        const firstChoiceId = field.choices?.[0] ? `${fieldId(field.key)}-opt-0` : fieldId(field.key);
        if (selected === undefined) {
          if (field.required) recordError(field, `Choose an option for ${label}.`, firstChoiceId);
          continue;
        }
        content[field.key] = selected;
        continue;
      }

      if (field.kind === 'multi-choice') {
        const selected = Array.isArray(value) ? value : [];
        const firstChoiceId = field.choices?.[0] ? `${fieldId(field.key)}-opt-0` : fieldId(field.key);
        if (selected.length === 0) {
          if (field.required) {
            const minMsg = field.minItems !== undefined && field.minItems > 1
              ? `Choose at least ${field.minItems} option(s).`
              : `Choose at least one option for ${label}.`;
            recordError(field, minMsg, firstChoiceId);
          }
          continue;
        }
        if (field.minItems !== undefined && selected.length < field.minItems) {
          recordError(field, `Choose at least ${field.minItems} option(s).`, firstChoiceId);
          continue;
        }
        if (field.maxItems !== undefined && selected.length > field.maxItems) {
          recordError(field, `Choose at most ${field.maxItems} option(s).`, firstChoiceId);
          continue;
        }
        content[field.key] = selected;
        continue;
      }

      if (field.kind === 'boolean') {
        content[field.key] = Boolean(value);
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      if (firstInvalidId) document.getElementById(firstInvalidId)?.focus();
      return;
    }

    void sendDecision('accept', content);
  }

  const controlsDisabled = disabled || pending;

  return (
    <article aria-labelledby={titleId} className="flex w-full flex-col rounded-card border border-border bg-card px-3.5 py-2 text-card-foreground">
      <h3 id={titleId} className="flex items-center gap-1.5 text-xs font-semibold">
        <HarnessIcon harness={agent} className="size-3.5 shrink-0" />
        <span>{questionHeading(entry, name)}</span>
      </h3>
      <p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{entry.message}</p>

      {entry.status !== 'waiting' ? (
        <p role="status" className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {entry.status === 'answered'
            ? `✓ ${entry.answer ?? 'Answered'}`
            : entry.status === 'skipped'
              ? 'You skipped this question.'
              : entry.status === 'withdrawn'
                ? 'The question was withdrawn.'
                : 'Stopped before you answered.'}
        </p>
      ) : !entry.answerable ? (
        <>
          <p className="mt-2 text-xs text-muted-foreground">
            This question can&apos;t be answered here. Skip it, then write your answer in the message box.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={controlsDisabled} onClick={() => void sendDecision('decline')}>
              Skip
            </Button>
          </div>
        </>
      ) : singleChoice ? (
        <>
          {entry.fields[0].title && entry.fields[0].title !== entry.message && (
            <p className="mt-2 text-xs font-medium">{entry.fields[0].title}</p>
          )}
          {entry.fields[0].description && (
            <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{entry.fields[0].description}</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {entry.fields[0].choices?.map((choice, index) => (
              <Button
                key={choice.value}
                id={index === 0 ? `${fieldId(entry.fields[0].key)}-opt-0` : undefined}
                type="button"
                size="sm"
                variant="outline"
                disabled={controlsDisabled}
                className="h-auto min-h-7 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]"
                onClick={() => {
                  setErrors({});
                  void sendDecision('accept', { [entry.fields[0].key]: choice.value });
                }}
              >
                <span className="flex min-w-0 max-w-full flex-col items-start">
                  <span>{choice.label}</span>
                  {choice.description && (
                    <span className="font-normal text-muted-foreground">{choice.description}</span>
                  )}
                </span>
              </Button>
            ))}
            <Button type="button" size="sm" variant="ghost" disabled={controlsDisabled} onClick={() => void sendDecision('decline')}>
              Skip
            </Button>
          </div>
          {errors[entry.fields[0].key] && (
            <p id={errId(entry.fields[0].key)} role="alert" className="mt-2 text-xs text-destructive">
              {errors[entry.fields[0].key]}
            </p>
          )}
        </>
      ) : singleChoiceWithOther ? (
        <form onSubmit={handleFormSubmit} noValidate aria-labelledby={titleId} className="mt-2 min-w-0 space-y-3">
          {(() => {
            const choiceField = entry.fields[0];
            const otherField = entry.fields[1];
            const selected = choiceValue(choiceField.key);
            const id = fieldId(otherField.key);
            const dId = descId(otherField.key);
            const eId = errId(otherField.key);
            const error = errors[otherField.key];
            const describedBy = [otherField.description ? dId : null, error ? eId : null].filter(Boolean).join(' ') || undefined;
            return (
              <>
                <div className="min-w-0">
                  {choiceField.title && choiceField.title !== entry.message && (
                    <p className="text-xs font-medium">{choiceField.title}</p>
                  )}
                  {choiceField.description && (
                    <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{choiceField.description}</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={choiceField.title ?? entry.message}>
                    {choiceField.choices?.map((choice, index) => {
                      const isSelected = selected === choice.value;
                      return (
                        <Button
                          key={choice.value}
                          id={index === 0 ? `${fieldId(choiceField.key)}-opt-0` : undefined}
                          type="button"
                          size="sm"
                          variant={isSelected ? 'secondary' : 'outline'}
                          aria-pressed={isSelected}
                          disabled={controlsDisabled}
                          className={`h-auto min-h-7 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]${isSelected ? ' border border-foreground/40' : ''}`}
                          onClick={() => {
                            setFieldValue(choiceField.key, isSelected ? undefined : choice.value);
                            setErrors((current) => {
                              if (!(otherField.key in current)) return current;
                              const next = { ...current };
                              delete next[otherField.key];
                              return next;
                            });
                          }}
                        >
                          <span className="flex min-w-0 max-w-full flex-col items-start">
                            <span>
                              {isSelected && <span aria-hidden="true">✓ </span>}
                              {choice.label}
                            </span>
                            {choice.description && (
                              <span className="font-normal text-muted-foreground">{choice.description}</span>
                            )}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                  {errors[choiceField.key] && (
                    <p id={errId(choiceField.key)} role="alert" className="mt-1 text-xs text-destructive">
                      {errors[choiceField.key]}
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label htmlFor={id} className="block text-xs font-medium sm:text-xs">
                    {otherField.title ?? 'Other'}
                  </Label>
                  {otherField.description && (
                    <p id={dId} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {otherField.description}
                    </p>
                  )}
                  <Input
                    id={id}
                    name={otherField.key}
                    type={inputTypeFor(otherField)}
                    size="sm"
                    value={stringValue(otherField.key)}
                    onChange={(event) => setFieldValue(otherField.key, event.target.value)}
                    onKeyDown={handleTextKeyDown}
                    maxLength={Math.min(MAX_STRING_LENGTH, otherField.maxLength ?? MAX_STRING_LENGTH)}
                    autoComplete={otherField.secret ? 'off' : undefined}
                    autoCorrect={otherField.secret ? 'off' : undefined}
                    autoCapitalize={otherField.secret ? 'none' : undefined}
                    spellCheck={otherField.secret ? false : undefined}
                    disabled={controlsDisabled}
                    aria-invalid={error ? true : false}
                    aria-describedby={describedBy}
                  />
                  {error && <p id={eId} role="alert" className="text-xs text-destructive">{error}</p>}
                </div>
              </>
            );
          })()}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="outline" disabled={controlsDisabled}>Send answer</Button>
            <Button type="button" size="sm" variant="ghost" disabled={controlsDisabled} onClick={() => void sendDecision('decline')}>
              Skip
            </Button>
          </div>
        </form>
      ) : (
        <form onSubmit={handleFormSubmit} noValidate aria-labelledby={titleId} className="mt-2 min-w-0 space-y-3">
          {entry.fields.map((field) => {
            const label = field.title ?? field.key;
            const id = fieldId(field.key);
            const dId = descId(field.key);
            const eId = errId(field.key);
            const error = errors[field.key];
            const describedBy = [field.description ? dId : null, error ? eId : null].filter(Boolean).join(' ') || undefined;

            if (field.kind === 'text' || field.kind === 'number' || field.kind === 'integer') {
              const noTextCorrection = field.secret || field.format === 'email' || field.format === 'uri';
              return (
                <div key={field.key} className="space-y-1">
                  <Label htmlFor={id} className="block text-xs font-medium sm:text-xs">
                    {label}
                    {field.required && <span className="ml-1 font-normal text-muted-foreground">(required)</span>}
                  </Label>
                  {field.description && (
                    <p id={dId} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{field.description}</p>
                  )}
                  <Input
                    id={id}
                    name={field.key}
                    type={field.secret ? 'password' : field.kind === 'text' ? inputTypeFor(field) : 'text'}
                    inputMode={field.kind === 'integer' ? 'numeric' : field.kind === 'number' ? 'decimal' : undefined}
                    size="sm"
                    value={stringValue(field.key)}
                    onChange={(event) => setFieldValue(field.key, event.target.value)}
                    onKeyDown={handleTextKeyDown}
                    maxLength={field.kind === 'text' ? Math.min(MAX_STRING_LENGTH, field.maxLength ?? MAX_STRING_LENGTH) : 64}
                    autoComplete={field.secret ? 'off' : undefined}
                    autoCorrect={noTextCorrection ? 'off' : undefined}
                    autoCapitalize={noTextCorrection ? 'none' : undefined}
                    spellCheck={noTextCorrection ? false : undefined}
                    required={field.required}
                    disabled={controlsDisabled}
                    aria-invalid={error ? true : false}
                    aria-describedby={describedBy}
                  />
                  {error && <p id={eId} role="alert" className="text-xs text-destructive">{error}</p>}
                </div>
              );
            }

            if (field.kind === 'boolean') {
              return (
                <div key={field.key} className="space-y-1">
                  <Label htmlFor={id} className="flex min-h-7 cursor-pointer items-start gap-2 py-1 text-xs font-medium leading-5 sm:text-xs">
                    <Checkbox
                      id={id}
                      checked={Boolean(values[field.key])}
                      onCheckedChange={(checked) => setFieldValue(field.key, Boolean(checked))}
                      disabled={controlsDisabled}
                      aria-describedby={describedBy}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span>{label}</span>
                      {field.description && (
                        <span id={dId} className="block font-normal text-muted-foreground">{field.description}</span>
                      )}
                    </span>
                  </Label>
                  {error && <p id={eId} role="alert" className="text-xs text-destructive">{error}</p>}
                </div>
              );
            }

            if (field.kind === 'choice') {
              const selected = choiceValue(field.key);
              return (
                <fieldset key={field.key} className="min-w-0 space-y-1" aria-describedby={describedBy}>
                  <legend className="text-xs font-medium">
                    {label}
                    {field.required && <span className="ml-1 font-normal text-muted-foreground">(required)</span>}
                  </legend>
                  {field.description && (
                    <p id={dId} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{field.description}</p>
                  )}
                  <RadioGroup
                    value={selected ?? null}
                    onValueChange={(next) => { if (typeof next === 'string') setFieldValue(field.key, next); }}
                    disabled={controlsDisabled}
                    aria-required={field.required || undefined}
                    aria-invalid={error ? true : false}
                    className="gap-1 pt-0.5"
                  >
                    {field.choices?.map((choice, index) => {
                      const optionId = `${id}-opt-${index}`;
                      return (
                        <Label
                          key={choice.value}
                          htmlFor={optionId}
                          className="flex min-h-7 cursor-pointer items-start gap-2 py-1 text-xs font-normal leading-5 sm:text-xs"
                        >
                          <Radio id={optionId} value={choice.value} className="mt-0.5" />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            <span className="font-medium">{choice.label}</span>
                            {choice.description && (
                              <span className="block text-muted-foreground">{choice.description}</span>
                            )}
                          </span>
                        </Label>
                      );
                    })}
                  </RadioGroup>
                  {error && <p id={eId} role="alert" className="text-xs text-destructive">{error}</p>}
                </fieldset>
              );
            }

            const selected = arrayValue(field.key);
            return (
              <fieldset
                key={field.key}
                className="min-w-0 space-y-1"
                aria-describedby={describedBy}
                aria-invalid={error ? true : false}
              >
                <legend className="text-xs font-medium">
                  {label}
                  {field.required && <span className="ml-1 font-normal text-muted-foreground">(required)</span>}
                </legend>
                {field.description && (
                  <p id={dId} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{field.description}</p>
                )}
                <div className="space-y-0.5 pt-0.5">
                  {field.choices?.map((choice, index) => {
                    const optionId = `${id}-opt-${index}`;
                    const checked = selected.includes(choice.value);
                    return (
                      <Label
                        key={choice.value}
                        htmlFor={optionId}
                        className="flex min-h-7 cursor-pointer items-start gap-2 py-1 text-xs font-normal leading-5 sm:text-xs"
                      >
                        <Checkbox
                          id={optionId}
                          checked={checked}
                          onCheckedChange={(nextChecked) => {
                            const next = nextChecked
                              ? [...selected, choice.value]
                              : selected.filter((item) => item !== choice.value);
                            setFieldValue(field.key, next);
                          }}
                          disabled={controlsDisabled}
                          className="mt-0.5"
                        />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="font-medium">{choice.label}</span>
                          {choice.description && (
                            <span className="block text-muted-foreground">{choice.description}</span>
                          )}
                        </span>
                      </Label>
                    );
                  })}
                </div>
                {error && <p id={eId} role="alert" className="text-xs text-destructive">{error}</p>}
              </fieldset>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="outline" disabled={controlsDisabled}>Send answer</Button>
            <Button type="button" size="sm" variant="ghost" disabled={controlsDisabled} onClick={() => void sendDecision('decline')}>
              Skip
            </Button>
          </div>
        </form>
      )}
    </article>
  );
}
