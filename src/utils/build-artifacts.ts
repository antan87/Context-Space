/** Only apply this rule to paths Git reports as untracked. */
export function isPythonBytecode(file: string): boolean {
  return file.endsWith('.pyc') || file.split('/').slice(0, -1).includes('__pycache__');
}
