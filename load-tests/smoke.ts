// Smoke: one user, every page once, one stream for 25 seconds. Run it first: it shows that the
// scripts and the cluster work, and it is no load at all.
import type { Options } from 'k6/options';
import { chart, dashboard, history, openStream, signInUsers, type Sessions, trade } from './lib.ts';

export const options: Options = {
  vus: 1,
  iterations: 1,
  discardResponseBodies: true,
  thresholds: {
    checks: ['rate==1'],
  },
};

export function setup(): Sessions {
  return signInUsers(1);
}

export default function (sessions: Sessions): void {
  dashboard(sessions);
  chart(sessions);
  history(sessions);
  trade(sessions);
  openStream(sessions);
}
