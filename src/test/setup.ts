import '@testing-library/jest-dom/vitest';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { createElement } from 'react';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { api } from '../api/client';
import { unwrap } from '../api/problem';
import { clearBearer } from '../auth/tokenStore';
import { server } from './server';

// jsdom's `crypto` implements getRandomValues but NOT `subtle`. The recording
// replay decrypt path (SLREC1 / WebCrypto) and OIDC PKCE need real WebCrypto, so
// install Node's implementation when the environment lacks it.
const g = globalThis as { crypto?: { subtle?: unknown } };
if (g.crypto?.subtle === undefined) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
}

// Each test file gets a fresh module graph, so the first query a file renders
// runs the whole request stack cold: React Query, the openapi-fetch client
// and its middleware, Node's fetch, and msw's interception and handler
// matching. That cold pass can eat the first test's 1 s findBy/waitFor budget
// (about 3x a warm render; close to the whole second on a shared two-CPU
// host, where "renders search results" timed out). One query run through the
// stack here halves that excess.
function WarmUp() {
  const health = useQuery({
    queryKey: ['test-setup-warm-up'],
    queryFn: async () => unwrap(await api.GET('/v1/healthz')),
  });
  return createElement('output', null, health.data?.status ?? 'pending');
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: 'error' });
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(WarmUp),
    ),
  );
  await screen.findByText('pass', undefined, { timeout: 60_000 });
  cleanup();
});
afterEach(() => {
  server.resetHandlers();
  clearBearer();
  sessionStorage.clear();
  localStorage.clear();
});
afterAll(() => {
  server.close();
});
