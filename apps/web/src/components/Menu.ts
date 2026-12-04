import { type RefObject, useEffect, useRef, useState } from 'react';

// Выпадающее меню: закрывается кликом вне его и по Escape.
export function useMenu<T extends HTMLElement = HTMLDivElement>(): {
  open: boolean;
  setOpen: (open: boolean | ((o: boolean) => boolean)) => void;
  root: RefObject<T | null>;
} {
  const root = useRef<T>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return { open, setOpen, root };
}
