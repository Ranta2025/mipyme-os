import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});

/**
 * jsdom does not implement `matchMedia`. The theme resolves the system
 * preference through it, so every test starts from "light system" and a test
 * that needs the dark preference overrides this stub.
 */
export type MatchMediaStub = (query: string) => MediaQueryList;

function createMatchMedia(matches: boolean): MatchMediaStub {
  return (query: string): MediaQueryList =>
    ({
      matches,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    });
}

if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: createMatchMedia(false),
  });
}
