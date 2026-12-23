export type ShowToast = (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;

/** The non-empty lines of a text field that holds one item per line. */
export const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);
