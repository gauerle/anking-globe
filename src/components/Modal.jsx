import React, { useEffect, useRef, useState } from 'react';

// A window over the page. The page behind is out of reach while it is open, Escape closes it,
// and focus returns to what opened it. Unless something inside asks for focus, the window takes it.
function Modal({ className, labelledBy, onClose, children }) {
  const ref = useRef(null);
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    const root = ref.current;
    // Notices stay outside this, since an inert one would not be announced
    const behind = [...root.parentElement.children].filter(el => !el.contains(root) && el.getAttribute('role') !== 'status');
    behind.forEach(el => (el.inert = true));
    if (!root.contains(document.activeElement)) root.focus({ preventScroll: true });
    return () => {
      behind.forEach(el => (el.inert = false));
      opener?.focus?.();
    };
  }, []);

  // Added once and kept, so a re-render during the key press cannot drop it
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = event => {
      if (event.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div ref={ref} className={className} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1}>
      {children}
    </div>
  );
}

export default Modal;
