import { useCallback, useState } from 'react';
import type { Toast } from './ToastStack.js';

export type ShowToast = (message: string, type?: Toast['type'], duration?: number) => void;

let lastToast = 0;

/** The short messages in the corner. Each one goes away by itself. */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((toast) => toast.id !== id)), []);
  const showToast = useCallback<ShowToast>((message, type = 'info', duration = 5000) => {
    lastToast += 1;
    const id = `toast-${lastToast}`;
    setToasts((prev) => [...prev, { id, message, type, duration }]);
    setTimeout(() => dismissToast(id), duration);
  }, [dismissToast]);
  return { toasts, showToast, dismissToast };
}
