// What the four tests share: signing in, one page visit, one open price stream.
import http, { type RefinedResponse, type ResponseType } from 'k6/http';
import exec from 'k6/execution';
import { check, fail, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

// k6 has this global, but its type definitions do not.
declare const crypto: { randomUUID(): string };

// No default: the hostname contains the lab's IP. After a teardown that IP can belong to
// somebody else, and an old default would send them the load.
const BASE_URL = requiredEnv('BASE_URL');
// The test accounts live on a public site, so their password stays out of git.
const PASSWORD = requiredEnv('LOAD_TEST_PASSWORD');

const SYMBOLS = ['AAPL', 'TSLA', 'GOOGL', 'MSFT', 'AMZN', 'NVDA', 'META', 'JPM', 'BAC', 'V', 'BRK.B', 'XOM', 'CVX', 'JNJ', 'UNH', 'PFE', 'KO', 'WMT'];
const SESSION_COOKIE = '__Host-session';

/** The session cookie of each signed-in account; setup() hands it to every virtual user. */
export type Sessions = string[];

const streamFirstByte = new Trend('stream_first_byte', true);
const streamsFailed = new Counter('streams_failed');

// --- Signing in ---

// Signs in `count` test accounts, one after the other, and returns their session cookies.
// Called from setup(), so password hashing in Keycloak is over before the measuring starts.
export function signInUsers(count: number): Sessions {
  const sessions: Sessions = [];
  for (let i = 1; i <= count; i++) {
    const email = `loadtest-${i}@example.com`;
    // The first run registers the accounts, later runs find them.
    const session = submitForm('/bff/login', 'loginAction', { username: email, password: PASSWORD })
      || submitForm('/bff/login?prompt=create', 'registrationAction', {
        email,
        firstName: 'Load Test',
        password: PASSWORD,
        'password-confirm': PASSWORD,
      });
    if (!session) {
      fail(`Could not sign in or register ${email}. Was it created with another password?`);
    }
    sessions.push(session);
  }
  return sessions;
}

// Opens a Keycloak page, posts its form and follows the redirects back to the app. Returns the
// session cookie, or undefined when Keycloak refused the form.
function submitForm(path: string, actionName: string, fields: Record<string, string>): string | undefined {
  // A jar of its own, or Keycloak would recognise the previous user.
  const jar = new http.CookieJar();
  
  const page = http.get(`${BASE_URL}${path}`, { jar, responseType: 'text' });
  // The theme draws the form with React, so the URL is in the page's script, not in a <form>.
  const action = new RegExp(`"${actionName}": "([^"]+)"`).exec(page.body ?? '')?.[1];
  if (action === undefined) {
    fail(`No ${actionName} on the Keycloak page (status ${page.status})`);
  }

  // In a script, / may be written as \/.
  http.post(action.replace(/\\\//g, '/'), fields, { jar });
  const cookie = jar.cookiesForURL(`${BASE_URL}/`)[SESSION_COOKIE];
  return cookie?.[0];
}

// --- Load ---

// One user opens one page. About 3.5 requests on average.
export function visitPage(sessions: Sessions): void {
  const dice = Math.random();
  if (dice < 0.4) dashboard(sessions);
  else if (dice < 0.7) chart(sessions);
  else if (dice < 0.85) history(sessions);
  else trade(sessions);
}

// frontend, bff, Redis (active-stocks reads 36 keys) and three Postgres reads.
export function dashboard(sessions: Sessions): void {
  getTogether(sessions, [
    '/',
    '/bff/me',
    '/quotes/discovery/active-stocks',
    '/portfolio/watchlist',
    '/portfolio/account',
    '/portfolio/alerts',
  ]);
}

// Aggregates 120 minutes of ticks in TimescaleDB.
export function chart(sessions: Sessions): void {
  const url = `${BASE_URL}/quotes/${randomSymbol()}/candles?interval=1m`;
  // `name` groups the URLs, which differ only in the symbol.
  const response = http.get(url, { headers: headers(sessions), tags: { name: '/quotes/:symbol/candles' } });
  expectStatus(response, 200);
}

// The newest 500 ticks of the last 15 minutes.
export function history(sessions: Sessions): void {
  const url = `${BASE_URL}/quotes/${randomSymbol()}/ticks`;
  const response = http.get(url, { headers: headers(sessions), tags: { name: '/quotes/:symbol/ticks' } });
  expectStatus(response, 200);
}

// The portfolio page, then a buy and a sell of one share, so the account never runs out of cash.
// An order answers 503 when the latest price is older than 5 seconds: that means the price
// pipeline (ingestor, Redpanda, consumer) is falling behind.
export function trade(sessions: Sessions): void {
  getTogether(sessions, ['/portfolio/account', '/portfolio/orders']);

  const symbol = randomSymbol();
  // Only sell what was bought.
  if (placeOrder(sessions, symbol, 'buy')) placeOrder(sessions, symbol, 'sell');
}

// Keeps one price stream open for 25 seconds. k6 has no SSE client; a plain GET that is cut off
// by its timeout holds the connection and reads the events just the same.
// Not longer: the server ends a stream when its token expires, and the bff only promises a token
// that is good for another 30 seconds.
export function openStream(sessions: Sessions): void {
  const response = http.get(`${BASE_URL}/stream?symbols=${SYMBOLS.join(',')}`, {
    headers: headers(sessions),
    timeout: '25s',
    tags: { name: '/stream' },
    // The timeout (status 0) is the plan, so it must not count in http_req_failed.
    responseCallback: http.expectedStatuses(0, 200),
  });
  // 1050 is k6's code for a timeout. Anything else ended early: refused, or cut by a server.
  const held = response.error_code === 1050 && response.timings.waiting > 0;
  check(response, { 'stream stayed open': () => held });
  if (held) {
    streamFirstByte.add(response.timings.waiting);
  } else {
    streamsFailed.add(1);
    sleep(1); // The app waits before it reconnects, too.
  }
}

// --- Helpers ---

function requiredEnv(name: string): string {
  const value = __ENV[name];
  if (!value) throw new Error(`Set ${name} (docs/runbooks/load-tests.md)`);
  return value;
}

// Each virtual user keeps one account. Orders lock the account's row, so all of them on one
// account would measure that lock and not the servers.
function headers(sessions: Sessions): Record<string, string> {
  return {
    Cookie: `${SESSION_COOKIE}=${sessions[exec.vu.idInTest % sessions.length]}`,
    // The bff's CSRF rule.
    'X-Requested-With': 'fetch',
  };
}

// Requests the paths at the same time, as a page does when it loads.
function getTogether(sessions: Sessions, paths: string[]): void {
  const params = { headers: headers(sessions) };
  const responses = http.batch(
    paths.map((path) => ({ method: 'GET', url: `${BASE_URL}${path}`, params: { ...params, tags: { name: path } } })),
  );
  for (const response of responses) expectStatus(response, 200);
}

function placeOrder(sessions: Sessions, symbol: string, side: 'buy' | 'sell'): boolean {
  const order = { symbol, side, quantity: 1, clientOrderId: crypto.randomUUID() };
  const response = http.post(`${BASE_URL}/portfolio/orders`, JSON.stringify(order), {
    headers: { ...headers(sessions), 'Content-Type': 'application/json' },
    tags: { name: `/portfolio/orders (${side})` },
  });
  return expectStatus(response, 201);
}

function expectStatus(response: RefinedResponse<ResponseType | undefined>, status: number): boolean {
  return check(response, { [`status is ${status}`]: () => response.status === status });
}

function randomSymbol(): string {
  return SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
}
