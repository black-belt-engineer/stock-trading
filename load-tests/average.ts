// Average load: a normal busy day. 10 page visits a second (about 35 requests a second) and 50
// open price streams, for 10 minutes. The cluster should do this easily.
import type { Options } from 'k6/options';
import { openStream, signInUsers, type Sessions, visitPage } from './lib.ts';

export const options: Options = {
  setupTimeout: '5m',
  discardResponseBodies: true,
  scenarios: {
    // A fixed number of visits per second: when the servers slow down, visitors keep coming.
    browse: {
      executor: 'ramping-arrival-rate',
      exec: 'browse',
      startRate: 0,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      stages: [
        { duration: '2m', target: 10 },
        { duration: '10m', target: 10 },
        { duration: '1m', target: 0 },
      ],
    },
    // One virtual user is one browser tab with the stream open.
    streams: {
      executor: 'ramping-vus',
      exec: 'stream',
      stages: [
        { duration: '2m', target: 50 },
        { duration: '10m', target: 50 },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '0s',
      gracefulStop: '0s',
    },
  },
  thresholds: {
    'http_req_failed{scenario:browse}': ['rate<0.01'],
    'http_req_duration{scenario:browse}': ['p(95)<500'],
    stream_first_byte: ['p(95)<1000'],
    streams_failed: ['count<5'],
    // Visits k6 could not start, because all its virtual users were still waiting.
    dropped_iterations: ['count<10'],
  },
};

export function setup(): Sessions {
  return signInUsers(50);
}

export function browse(sessions: Sessions): void {
  visitPage(sessions);
}

export function stream(sessions: Sessions): void {
  openStream(sessions);
}
