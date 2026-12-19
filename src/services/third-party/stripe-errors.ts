import { BadGatewayException, Logger } from '@nestjs/common';

/** Errors from the Stripe library carry a type like "StripeInvalidRequestError". */
export function isStripeError(
  e: unknown,
): e is { type: string; code?: string; message: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { type?: unknown }).type === 'string' &&
    (e as { type: string }).type.startsWith('Stripe')
  );
}

/** Stripe no longer has the thing asked for (test data reset, or test and live keys mixed). */
export function isMissingInStripe(e: unknown): boolean {
  return isStripeError(e) && e.code === 'resource_missing';
}

/** A Stripe failure as a 502 saying Stripe failed, not a bare 500; anything else as it is. */
export function toHttpError(e: unknown, logger: Logger): unknown {
  if (!isStripeError(e)) return e;
  logger.error(`Stripe request failed: ${e.type} ${e.code ?? ''} ${e.message}`);
  return new BadGatewayException({
    statusCode: 502,
    code: 'stripe_error',
    message: 'Stripe couldn’t do that just now. Try again.',
  });
}

/** Runs a Stripe call, turning its failures into toHttpError's. */
export async function callStripe<T>(
  request: () => Promise<T>,
  logger: Logger,
): Promise<T> {
  try {
    return await request();
  } catch (e) {
    throw toHttpError(e, logger);
  }
}
