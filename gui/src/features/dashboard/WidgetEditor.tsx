import { useState } from 'react';
import { ArrowLeft, Play, Plus, Trash2 } from 'lucide-react';
import type { Connection, QueryPreview, Vendor, WidgetContent, WidgetDrawing } from '../../../../src/shared/dashboard.js';
import { Button, Composer, IconButton, Input } from '../../design/index.js';
import { compileFormula, fieldExpression } from '../../../../src/shared/dashboard-formula.js';
import { WidgetChart } from './WidgetChart.js';

import { chartValues, fieldClass, selectClass, surface } from './widget.js';
type Column = { name: string; path: string };

function validation(columns: Column[], draw: WidgetDrawing) {
  const names = columns.map((c) => c.name.trim());
  if (names.includes('') || new Set(names).size !== names.length) return 'Give every column a different name.';
  if (names.some((name) => !/^[a-zA-Z_]\w{0,39}$/.test(name)))
    return 'Name columns with letters, digits and underscores. Start with a letter or underscore.';
  if (draw.kind === 'code') return draw.code?.trim() ? undefined : 'Write the code that draws the widget.';
  if (draw.kind === 'table') return;
  if (draw.label && !names.includes(draw.label)) return 'Choose a label column.';
  if (draw.formula !== undefined) {
    try {
      compileFormula(draw.formula, names);
    } catch (e) {
      return (e as Error).message;
    }
  } else if (!draw.value || !names.includes(draw.value)) return 'Choose a value column.';
}

interface Props {
  initial: WidgetContent;
  vendor: Vendor;
  connection: Connection;
  editing: boolean;
  onBack: () => void;
  onPreview: (content: WidgetContent) => Promise<QueryPreview>;
  onSave: (content: WidgetContent) => Promise<void>;
}

export function WidgetEditor({ initial, vendor, connection, editing, onBack, onPreview, onSave }: Props) {
  const [title, setTitle] = useState(initial.title);
  const [about, setAbout] = useState(initial.about ?? '');
  const [query, setQuery] = useState(initial.query);
  const [minutes, setMinutes] = useState(String(initial.everyMinutes));
  const [rows, setRows] = useState(initial.shape.rows);
  const [columns, setColumns] = useState<Column[]>(() =>
    Object.entries(initial.shape.columns).map(([name, path]) => ({ name, path })),
  );
  const [draw, setDraw] = useState(initial.draw);
  const [preview, setPreview] = useState<{ key: string; data: QueryPreview }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const shape = { rows: rows.trim(), columns: Object.fromEntries(columns.map((c) => [c.name.trim(), c.path.trim()])) };
  const key = JSON.stringify([query, shape, connection.id, vendor.digest]);
  const result = preview?.key === key ? preview.data : undefined;
  const names = Object.keys(shape.columns);
  const formula = draw.formula !== undefined;
  const table = draw.kind === 'table';
  const code = draw.kind === 'code';
  const invalid = validation(columns, draw);
  const problem = invalid || (result?.rows && chartValues(draw, result.rows).error);
  const content: WidgetContent = {
    title: title.trim(),
    about: about.trim() || undefined,
    vendor: vendor.id,
    query,
    everyMinutes: Number(minutes),
    shape,
    draw: table
      ? { kind: 'table' }
      : code
        ? { kind: 'code', code: draw.code }
        : { ...draw, code: undefined, label: draw.label || undefined, unit: draw.unit || undefined, value: formula ? undefined : draw.value },
  };
  async function submit(save: boolean) {
    setBusy(true);
    setError('');
    try {
      if (save) await onSave(content);
      else setPreview({ key, data: await onPreview(content) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function changeColumn(index: number, patch: Partial<Column>) {
    const old = columns[index].name.trim();
    setColumns(columns.map((c, i) => (i === index ? { ...c, ...patch } : c)));
    if (patch.name !== undefined)
      setDraw({
        ...draw,
        label: draw.label === old ? patch.name.trim() : draw.label,
        value: draw.value === old ? patch.name.trim() : draw.value,
      });
  }
  return (
    <form
      className="@container space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(true);
      }}
    >
      <div className="flex items-center gap-2">
        <IconButton label="Back to dashboard" icon={<ArrowLeft />} onClick={onBack} disabled={busy} />
        <h2 className="text-base font-semibold">{editing ? 'Edit widget' : 'Add widget'}</h2>
      </div>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 @3xl:grid-cols-2">
        <div className={surface + ' space-y-4'}>
          <label className={fieldClass}>
            Widget title
            <Input
              required
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Request volume"
            />
          </label>
          <label className={fieldClass}>
            What it means
            <Input
              maxLength={500}
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              placeholder="Below 5 for three days means the page needs work"
            />
            <span className="text-xs font-normal text-muted-foreground">Agents read this when they decide something with it.</span>
          </label>
          <div className="break-words text-sm">
            {vendor.name} · {connection.name}
            <div className="font-mono text-xs text-muted-foreground">{connection.origin}</div>
          </div>
          <label className={fieldClass}>
            {vendor.language === 'path' ? 'Request path' : vendor.language === 'graphql' ? 'GraphQL query' : 'Query'}
            <Composer mono rows={3} className="min-h-20" required value={query} onChange={setQuery} />
          </label>
          <p className="text-xs text-muted-foreground">
            Keep keys in the connection. The widget saves the query as plain text.
          </p>
          <label className={fieldClass}>
            Rows path
            <Input
              value={rows}
              onChange={(e) => setRows(e.target.value)}
              placeholder="data.items or blank for the whole response"
            />
          </label>
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Columns</h3>
            <p className="text-xs text-muted-foreground">
              Name each field and enter its path within a row, such as stats.count.
            </p>
            {columns.map((column, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  required
                  aria-label={'Column ' + (i + 1) + ' name'}
                  placeholder="Name"
                  value={column.name}
                  onChange={(e) => changeColumn(i, { name: e.target.value })}
                />
                <Input
                  aria-label={'Column ' + (i + 1) + ' path'}
                  placeholder="Path"
                  value={column.path}
                  onChange={(e) => changeColumn(i, { path: e.target.value })}
                />
                <IconButton
                  label={'Remove column ' + (i + 1)}
                  icon={<Trash2 />}
                  disabled={columns.length === 1}
                  onClick={() => setColumns(columns.filter((_, n) => n !== i))}
                />
              </div>
            ))}
            <Button
              variant="ghost"
              disabled={columns.length >= 20}
              onClick={() => setColumns([...columns, { name: '', path: '' }])}
            >
              <Plus /> Add column
            </Button>
          </div>
          <label className={fieldClass}>
            Refresh interval in minutes
            <Input type="number" min={1} max={1440} required value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </label>
        </div>
        <div className={surface + ' space-y-4'}>
          <div className="grid grid-cols-2 gap-3">
            <label className={fieldClass}>
              Display
              <select
                className={selectClass}
                value={draw.kind}
                onChange={(e) => setDraw({ ...draw, kind: e.target.value as WidgetDrawing['kind'] })}
              >
                <option value="number">Number</option>
                <option value="line">Line</option>
                <option value="bars">Bars</option>
                <option value="table">Table</option>
                <option value="code">Your own code</option>
              </select>
            </label>
            {!table && !code && (
              <label className={fieldClass}>
                Unit
                <Input
                  maxLength={20}
                  placeholder="%, ms"
                  value={draw.unit ?? ''}
                  onChange={(e) => setDraw({ ...draw, unit: e.target.value })}
                />
              </label>
            )}
          </div>
          {code && (
            <label className={fieldClass}>
              Drawing code
              <Composer mono rows={8} maxLength={20000} value={draw.code ?? ''} onChange={(value) => setDraw({ ...draw, code: value })} />
              <span className="text-xs font-normal text-muted-foreground">
                JavaScript that returns one &lt;svg&gt; as text. It gets rows, width, height and colors, and runs without network.
              </span>
            </label>
          )}
          {!table && !code && (
            <>
              <label className={fieldClass}>
                Label column
                <select
                  className={selectClass}
                  value={draw.label ?? ''}
                  onChange={(e) => setDraw({ ...draw, label: e.target.value })}
                >
                  <option value="">Row number</option>
                  {names.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label className={fieldClass}>
                Value
                <select
                  className={selectClass}
                  value={formula ? 'formula' : 'field:' + (draw.value ?? '')}
                  onChange={(e) => {
                    const selected = e.target.value;
                    setDraw(
                      selected === 'formula'
                        ? { ...draw, formula: fieldExpression(draw.value || names[0]) }
                        : { ...draw, value: selected.slice(6), formula: undefined },
                    );
                  }}
                >
                  <option disabled value="field:">
                    Choose a field
                  </option>
                  {names.map((n) => (
                    <option value={'field:' + n} key={n}>
                      {n}
                    </option>
                  ))}
                  <option value="formula">Formula</option>
                </select>
              </label>
              {formula && (
                <>
                  <label className={fieldClass}>
                    Formula
                    <Composer
                      className="min-h-20"
                      mono
                      rows={2}
                      maxLength={500}
                      value={draw.formula ?? ''}
                      onChange={(value) => setDraw({ ...draw, formula: value })}
                    />
                  </label>
                  <p className="text-xs text-muted-foreground">
                    Use + − * / and parentheses. The formula runs once per row.
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {names.map((n) => (
                      <Button
                        key={n}
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setDraw({ ...draw, formula: ((draw.formula || '') + ' ' + fieldExpression(n)).trim() })
                        }
                      >
                        {n}
                      </Button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <div className="space-y-3 border-t pt-4">
            <Button variant="outline" disabled={busy || !query.trim() || !!invalid} onClick={() => void submit(false)}>
              <Play /> Run preview
            </Button>
            <p className="break-all text-xs text-muted-foreground">Sends this query once to {connection.origin}.</p>
            {result?.problem && (
              <p role="alert" className="text-sm text-destructive">
                {result.problem.message}
              </p>
            )}
            {result?.rows && !problem && <WidgetChart compact rows={result.rows} draw={draw} title={title} />}
            {result?.sample && (
              <details className="text-xs">
                <summary className="cursor-pointer">Response sample</summary>
                <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3">
                  {result.sample}
                </pre>
              </details>
            )}
          </div>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !!problem || !title.trim() || !query.trim()}>
          {editing ? 'Save changes' : 'Save widget'}
        </Button>
      </div>
    </form>
  );
}
