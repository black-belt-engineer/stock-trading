// Spike: a news headline. From the average load to 8 times as much within 10 seconds, for one
// minute, then back. Nothing scales up in that time (there is no autoscaler), so slower answers
// during the spike are fine. What matters: few errors, no Pod restarts, and normal speed after.
import type { Options } from 'k6/options';
import { openStream, signInUsers, type Sessions, visitPage } from './lib.ts';

export const options: Options = {
  setupTimeout: '5m',
  discardResponseBodies: true,
  scenarios: {
    spike: {
      executor: 'ramping-arrival-rate',
      exec: 'browse',
      startRate: 10,
      timeUnit: '1s',
      preAllocatedVUs: 200,
      stages: [
        { duration: '2m', target: 10 },
        { duration: '10s', target: 80 },
        { duration: '1m', target: 80 },
        { duration: '10s', target: 10 },
      ],
    },
    // The average load again, 30 seconds after the spike. Its own scenario, so it gets its own
    // thresholds: the same ones as average.ts.
    recovery: {
      executor: 'constant-arrival-rate',
      exec: 'browse',
      startTime: '230s',
      duration: '2m',
      rate: 10,
      timeUnit: '1s',
      preAllocatedVUs: 50,
    },
    // The streams jump at the same moment as the visits.
    streams: {
      executor: 'ramping-vus',
      exec: 'stream',
      startVUs: 50,
      stages: [
        { duration: '2m', target: 50 },
        { duration: '10s', target: 200 },
        { duration: '1m', target: 200 },
        { duration: '10s', target: 50 },
        { duration: '150s', target: 50 },
      ],
      gracefulRampDown: '0s',
      gracefulStop: '0s',
    },
  },
  thresholds: {
    'http_req_failed{scenario:spike}': ['rate<0.05'],
    'http_req_duration{scenario:spike}': ['p(95)<3000'],
    'http_req_failed{scenario:recovery}': ['rate<0.01'],
    'http_req_duration{scenario:recovery}': ['p(95)<500'],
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
