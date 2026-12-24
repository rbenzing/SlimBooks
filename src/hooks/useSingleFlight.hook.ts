import { useCallback, useRef, useState } from 'react';

/**
 * Runs `action` only when the previous run has finished, so a second click
 * cannot save a second record. The ref refuses the call; the state is for
 * disabling the button.
 */
export function useSingleFlight<A extends unknown[]>(
  action: (...args: A) => void | Promise<void>
): [(...args: A) => Promise<void>, boolean] {
  const busy = useRef(false);
  const [isRunning, setIsRunning] = useState(false);

  const run = useCallback(async (...args: A) => {
    if (busy.current) return;
    busy.current = true;
    setIsRunning(true);
    try {
      await action(...args);
    } finally {
      busy.current = false;
      setIsRunning(false);
    }
  }, [action]);

  return [run, isRunning];
}
