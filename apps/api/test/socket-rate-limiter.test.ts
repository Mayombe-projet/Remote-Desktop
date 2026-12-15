import { describe, expect, it } from 'vitest';
import { SocketRateLimiter } from '../src/modules/realtime/socket-rate-limiter';

describe('SocketRateLimiter', () => {
  it('accepte jusqu’à la limite puis refuse, et repart à la fenêtre suivante', () => {
    let now = 0;
    const limiter = new SocketRateLimiter(3, 1000, () => now);
    expect([1, 2, 3, 4].map(() => limiter.allow('s1'))).toEqual([true, true, true, false]);
    expect(limiter.allow('s2')).toBe(true);
    now = 1000;
    expect(limiter.allow('s1')).toBe(true);
  });
});
