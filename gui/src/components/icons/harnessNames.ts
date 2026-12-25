import { harnessLook } from '../../harnesses/catalogue.js';

const withoutParenthetical = (name: string) => name.replace(/\s*\([^)]*\)$/, '').trim();

/**
 * A readable name for a harness id or label. `known` is the registry from `/api/harnesses`:
 * where a component has it, a harness this file has not heard of is named from it, not by its raw id.
 */
export const harnessName = (id: string, known?: ReadonlyArray<{ id: string; name: string }>) => {
  if (!id) return '';
  const key = id.toLowerCase().trim();
  if (key === 'shell') return 'Shell';
  const look = harnessLook(key) ?? harnessLook(key.replace(/\s*\([^)]*\)$/, ''));
  if (look) return look.product;
  const registered = known?.find((harness) => harness.id === key)?.name;
  if (registered) return withoutParenthetical(registered) || registered;
  return withoutParenthetical(id) || id;
};
