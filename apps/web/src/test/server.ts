import { setupServer } from 'msw/node';

/** One MSW server for the whole web suite; tests add handlers with `server.use(...)`. */
export const server = setupServer();
