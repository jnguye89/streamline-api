import { BadRequestException } from '@nestjs/common';
import {
  listedSince,
  MAX_DAYS_AHEAD,
  parseStartsAt,
  SHOWN_AFTER_START_MS,
} from './planned-live-rules';

describe('planned live rules', () => {
  const now = new Date('2026-12-02T18:00:00Z');
  const DAY = 24 * 60 * 60 * 1000;

  it('accepts a time later on', () => {
    expect(parseStartsAt('2026-12-05T20:00:00Z', now).toISOString()).toBe(
      '2026-12-05T20:00:00.000Z',
    );
  });

  it('allows a time picked just as it passes', () => {
    expect(() =>
      parseStartsAt(new Date(now.getTime() - 60_000).toISOString(), now),
    ).not.toThrow();
  });

  it.each([
    ['nonsense', 'not a date'],
    ['empty', ''],
    ['a number', 1767376800000],
    ['missing', undefined],
    ['past', '2026-12-02T17:00:00Z'],
    [
      'too far ahead',
      new Date(now.getTime() + (MAX_DAYS_AHEAD + 1) * DAY).toISOString(),
    ],
  ])('refuses %s', (_name, value) => {
    expect(() => parseStartsAt(value, now)).toThrow(BadRequestException);
  });

  it('lists lives a little after they were due', () => {
    expect(now.getTime() - listedSince(now).getTime()).toBe(
      SHOWN_AFTER_START_MS,
    );
  });
});
