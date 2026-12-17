import { useEffect, useState } from 'react';

export function useAntiCapture(active: boolean) {
  const [tabHidden, setTabHidden] = useState(false);
  const [captureBlockedAt, setCaptureBlockedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!active) {
      setTabHidden(false);
      setCaptureBlockedAt(null);
      document.body.classList.remove('anti-capture-print-block');
      return;
    }

    document.body.classList.add('anti-capture-print-block');

    let timer: ReturnType<typeof setTimeout> | null = null;

    const triggerCaptureShield = () => {
      setCaptureBlockedAt(Date.now());
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setCaptureBlockedAt(null);
      }, 2400);

      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          void navigator.clipboard.writeText('').catch(() => {});
        }
      } catch {
        // Ignore clipboard permission errors
      }
    };

    const handleVisibilityChange = () => {
      setTabHidden(document.visibilityState === 'hidden');
    };

    const handleBeforePrint = () => {
      setTabHidden(true);
    };

    const handleAfterPrint = () => {
      setTabHidden(document.visibilityState === 'hidden');
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        e.preventDefault();
        e.stopPropagation();
        triggerCaptureShield();
        return;
      }

      // Common save / print / view-source / screenshot-tool shortcuts
      if (
        (mod && (key === 'p' || key === 's' || key === 'u')) ||
        (mod && e.shiftKey && (key === 's' || key === 'i' || key === 'c' || key === 'j'))
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (key === 'p' || (e.shiftKey && key === 's')) {
          triggerCaptureShield();
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        e.preventDefault();
        triggerCaptureShield();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);

    return () => {
      if (timer) clearTimeout(timer);
      document.body.classList.remove('anti-capture-print-block');
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
    };
  }, [active]);

  return {
    shieldActive: active && (tabHidden || captureBlockedAt !== null),
    captureNoticeActive: active && captureBlockedAt !== null,
    dismissShield: () => {
      setTabHidden(false);
      setCaptureBlockedAt(null);
    },
  };
}
