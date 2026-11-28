import { SPECTRUM_DURATION_MS } from './spectrum-trail.js';

export function createSpectrumClock(now, duration = SPECTRUM_DURATION_MS) {
  return { until: now + duration, pausedAt: null, remaining: duration };
}
export function spectrumRemaining(clock, now) {
  if (!clock) return 0;
  return clock.pausedAt === null ? Math.max(0, clock.until - now) : clock.remaining;
}
export function pauseSpectrumClock(clock, now) {
  if (!clock || clock.pausedAt !== null) return clock;
  return { ...clock, pausedAt: now, remaining: spectrumRemaining(clock, now) };
}
export function resumeSpectrumClock(clock, now) {
  if (!clock || clock.pausedAt === null) return clock;
  return { until: now + clock.remaining, pausedAt: null, remaining: clock.remaining };
}
