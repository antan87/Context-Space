/** A numeric expression language. Widget text never becomes executable JavaScript. */
export type Sample = Record<string, unknown>;
type Expression = (sample: Sample) => number;

export function fieldExpression(name: string) {
  return /^[a-zA-Z_]\w*$/.test(name) ? name : JSON.stringify(name);
}

/** Parse once per widget, then evaluate the same expression for every sample. */
export function compileFormula(source: string, fields?: string[]): Expression {
  if (source.length > 500) throw new Error('Use 500 characters or fewer.');
  const tokens = source.match(/"(?:[^"\\]|\\.)*"|[a-zA-Z_]\w*|\d+(?:\.\d+)?|\.\d+|\S/g) ?? [];
  let index = 0;

  function atom(): Expression {
    const token = tokens[index++];
    if (!token) throw new Error('Expected a number or a field.');
    if (token === '(') {
      const inner = sum();
      if (tokens[index++] !== ')') throw new Error('Missing closing parenthesis.');
      return inner;
    }
    if (token === '-') {
      const value = atom();
      return (row) => -value(row);
    }
    if (/^[\d.]/.test(token) && Number.isFinite(Number(token))) return () => Number(token);
    if (!/^[a-zA-Z_]/.test(token) && !(token.startsWith('"') && token.length > 1)) {
      throw new Error('Use fields, numbers, + − * / and parentheses.');
    }
    let field: string;
    try {
      field = token.startsWith('"') ? JSON.parse(token) : token;
    } catch {
      throw new Error('Invalid quoted field name.');
    }
    if (fields && !fields.includes(field)) throw new Error('Unknown column “' + field + '”.');
    return (row) => {
      const value = Object.hasOwn(row, field) ? row[field] : undefined;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('Expected a numeric field named “' + field + '”.');
      }
      return value;
    };
  }

  function product(): Expression {
    let result = atom();
    while (tokens[index] === '*' || tokens[index] === '/') {
      const op = tokens[index++];
      const left = result;
      const right = atom();
      result = (row) => {
        const a = left(row),
          b = right(row);
        if (op === '/' && b === 0) throw new Error('Cannot divide by zero.');
        return op === '*' ? a * b : a / b;
      };
    }
    return result;
  }

  function sum(): Expression {
    let result = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const op = tokens[index++];
      const left = result;
      const right = product();
      result = (row) => (op === '+' ? left(row) + right(row) : left(row) - right(row));
    }
    return result;
  }

  const evaluate = sum();
  if (index !== tokens.length) throw new Error('Unexpected “' + tokens[index] + '”. Use + − * / and parentheses.');
  return (row) => {
    const value = evaluate(row);
    if (!Number.isFinite(value)) throw new Error('Result is outside the chart range.');
    return value;
  };
}
