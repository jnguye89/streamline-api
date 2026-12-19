import { BadRequestException } from '@nestjs/common';

/** What a new account charges until they pick a price: $4.99 a month. */
export const DEFAULT_SUBSCRIPTION_PRICE_CENTS = 499;
/**
 * The lowest monthly price a creator can set: $2.99. Card fees are about 2.9% + 30¢ a payment
 * and Stripe Connect adds a monthly fee per paid creator, so much below this the fees eat most
 * of each payment.
 */
export const MIN_SUBSCRIPTION_PRICE_CENTS = 299;
/** The highest monthly price a creator can set: $999.99. */
export const MAX_SUBSCRIPTION_PRICE_CENTS = 99_999;

/**
 * A price saved before the minimum went up reads as the minimum, so nobody is charged less
 * than it.
 */
export function atLeastMinimum(cents: number): number {
  return Math.max(cents, MIN_SUBSCRIPTION_PRICE_CENTS);
}

/** A monthly subscription price in whole cents, or a 400 saying what's allowed. */
export function parseSubscriptionPrice(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_SUBSCRIPTION_PRICE_CENTS ||
    value > MAX_SUBSCRIPTION_PRICE_CENTS
  ) {
    throw new BadRequestException(
      `priceCents must be a whole number of cents from ${MIN_SUBSCRIPTION_PRICE_CENTS} to ${MAX_SUBSCRIPTION_PRICE_CENTS}`,
    );
  }
  return value;
}
