import { useEffect, useRef } from 'react';

let openDialogs = 0;

export function shouldYieldToExecutionReview(element: Element, review: Element | null): boolean {
  if (!review) return false;
  return !review.contains(element) && !element.contains(review);
}

export function useDialogFocus(onClose: () => void, busy: boolean, options?: { initialFocusSelector?: string }) {
  const dialog = useRef<HTMLElement>(null);
  const optionsRef = useRef({ onClose, busy, initialFocusSelector: options?.initialFocusSelector });
  optionsRef.current = { onClose, busy, initialFocusSelector: options?.initialFocusSelector };
  useEffect(() => {
    const element = dialog.current; if (!element) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    openDialogs++;
    const overflow = document.body.style.overflow;
    if (openDialogs === 1) document.body.style.overflow = 'hidden';
    const controls = () => Array.from(element.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]'))
      .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length > 0);
    const focusFirst = () => {
      const selector = optionsRef.current.initialFocusSelector;
      const preferred = selector ? element.querySelector<HTMLElement>(selector) : undefined;
      (preferred && !preferred.matches(':disabled') ? preferred : controls()[0] ?? element).focus();
    };
    const yieldToReview = () => shouldYieldToExecutionReview(element, document.querySelector('[data-execution-review]'));
    const keydown = (event: KeyboardEvent) => {
      if (yieldToReview()) return;
      if (event.key === 'Escape') {
        event.preventDefault(); if (!optionsRef.current.busy) optionsRef.current.onClose();
      }
      if (event.key !== 'Tab') return;
      const items = controls(), first = items[0], last = items.at(-1), active = document.activeElement;
      if (!first) { event.preventDefault(); element.focus(); return; }
      if (event.shiftKey && (active === first || active === element || !element.contains(active))) { event.preventDefault(); last!.focus(); }
      else if (!event.shiftKey && (active === last || active === element || !element.contains(active))) { event.preventDefault(); first.focus(); }
    };
    const focusin = (event: FocusEvent) => { if (!yieldToReview() && !element.contains(event.target as Node)) focusFirst(); };
    focusFirst(); document.addEventListener('keydown', keydown); document.addEventListener('focusin', focusin);
    return () => {
      document.removeEventListener('keydown', keydown); document.removeEventListener('focusin', focusin);
      openDialogs = Math.max(0, openDialogs - 1);
      if (openDialogs === 0) document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return dialog;
}
