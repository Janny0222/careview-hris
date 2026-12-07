import { z } from 'zod';

// No `new Function` JIT: the production CSP has no 'unsafe-eval', and zod's eval probe would
// otherwise log a script-src violation. Imported first in main.tsx, before any schema runs.
z.config({ jitless: true });
