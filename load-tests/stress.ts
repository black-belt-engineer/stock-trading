// Stress: where is the limit? Five steps of 3 minutes, from 2 to 10 times the average load. The
// two workers have 4 vCPUs together; the last steps are meant to be more than they can do.
// The test stops by itself when the cluster is clearly overloaded: the step it stopped in is
// the answer. Reaching the end means the limit is higher than 100 visits a second.
import type { Options } from 'k6/options';
import { openStream, signInUsers, type Sessions, visitPage } from './lib.ts';

export const options: Options = {
  setupTimeout: '5m',
  discardResponseBodies: true,
  scenarios: {
    browse: {
      executor: 'ramping-arrival-rate',
      exec: 'browse',
      startRate: 0,
      timeUnit: '1s',
      preAllocatedVUs: 200,
      // 30 seconds up, 2.5 minutes flat. Times 3.5 for requests per second.
      stages: [
        { duration: '30s', target: 20 },
        { duration: '150s', target: 20 },
        { duration: '30s', target: 40 },
        { duration: '150s', target: 40 },
        { duration: '30s', target: 60 },
        { duration: '150s', target: 60 },
        { duration: '30s', target: 80 },
        { duration: '150s', target: 80 },
        { duration: '30s', target: 100 },
        { duration: '150s', target: 100 },
        { duration: '1m', target: 0 },
      ],
    },
    // Up to 200 streams over the same 15 minutes. Each gets 18 events a second.
    streams: {
      executor: 'ramping-vus',
      exec: 'stream',
      stages: [
        { duration: '15m', target: 200 },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '0s',
      gracefulStop: '0s',
    },
  },
  // Counted from the start of the test, so a bad step needs a while to show up here.
  thresholds: {
    'http_req_failed{scenario:browse}': [{ threshold: 'rate<0.05', abortOnFail: true, delayAbortEval: '1m' }],
    'http_req_duration{scenario:browse}': [{ threshold: 'p(95)<2000', abortOnFail: true, delayAbortEval: '1m' }],
    // No abort: more than a few means the limit is reached, even if answers are still fast.
    dropped_iterations: ['count<100'],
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
