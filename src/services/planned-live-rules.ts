import { BadRequestException } from '@nestjs/common';

/** How many lives someone can have planned at once. */
export const MAX_PLANNED_LIVES = 10;
/** How far ahead a live can be planned. */
export const MAX_DAYS_AHEAD = 30;
/** A planned live stays listed this long after it was due to start, in case it runs late. */
export const SHOWN_AFTER_START_MS = 2 * 60 * 60 * 1000;
/** A little slack for a phone's clock, or a time picked just as it passes. */
const PAST_SLACK_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Checks when a planned live starts: a real time, not past, and not too far ahead. */
export function parseStartsAt(value: unknown, now = new Date()): Date {
  const startsAt =
    typeof value === 'string' && value.trim() ? new Date(value) : null;
  if (!startsAt || Number.isNaN(startsAt.getTime())) {
    throw new BadRequestException('startsAt must be an ISO 8601 date and time');
  }
  if (startsAt.getTime() < now.getTime() - PAST_SLACK_MS) {
    throw new BadRequestException('That time has already passed');
  }
  if (startsAt.getTime() > now.getTime() + MAX_DAYS_AHEAD * DAY_MS) {
    throw new BadRequestException(
      `A live can be planned up to ${MAX_DAYS_AHEAD} days ahead`,
    );
  }
  return startsAt;
}

/** The earliest start a planned live can have and still be listed. */
export function listedSince(now = new Date()): Date {
  return new Date(now.getTime() - SHOWN_AFTER_START_MS);
}
