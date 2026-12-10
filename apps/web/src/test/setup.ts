import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { server } from './server';

// The root `pnpm test` runs the api and web projects side by side; under that CPU load a lazy
// route's first transform can take longer than the default 1 s that findBy*/waitFor wait.
configure({ asyncUtilTimeout: 5000 });

// jsdom has no matchMedia. Report reduced motion (so Motion renders final states at once, which
// also exercises the reduced-motion path) and a light colour scheme.
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string): MediaQueryList =>
    ({
      matches: query.includes('reduce'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList,
});

// input-otp probes for password-manager badges with elementFromPoint, which jsdom lacks.
document.elementFromPoint ??= () => null;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
});

afterAll(() => {
  server.close();
});

// jsdom has no ResizeObserver; Radix checkboxes and popper-based parts measure with it.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
