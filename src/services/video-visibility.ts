import { BadRequestException } from '@nestjs/common';
import {
  UpdateVideoVisibilityDto,
  VideoVisibilityDto,
} from 'src/dto/video.dto';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

const MAX_PRICE_CENTS = 100_000;

/** Undefined keeps the current price; null clears it. */
function resolvePrice(
  name: string,
  next: unknown,
  current: number | null | undefined,
): number | null {
  if (next === undefined) return current ?? null;
  if (next === null) return null;
  if (
    typeof next !== 'number' ||
    !Number.isInteger(next) ||
    next < 1 ||
    next > MAX_PRICE_CENTS
  ) {
    throw new BadRequestException(
      `${name} must be a whole number of cents from 1 to ${MAX_PRICE_CENTS}, or null`,
    );
  }
  return next;
}

/** Checks a requested type and prices, filling left-out prices from the current ones. */
export function resolveVisibility(
  update: UpdateVideoVisibilityDto | null | undefined,
  current: { rentPriceCents?: number | null; buyPriceCents?: number | null },
): Omit<VideoVisibilityDto, 'id'> {
  if (!update || !Object.values(VideoVisibility).includes(update.visibility)) {
    throw new BadRequestException('Unknown visibility');
  }
  const next = {
    visibility: update.visibility,
    rentPriceCents: resolvePrice(
      'rentPriceCents',
      update.rentPriceCents,
      current.rentPriceCents,
    ),
    buyPriceCents: resolvePrice(
      'buyPriceCents',
      update.buyPriceCents,
      current.buyPriceCents,
    ),
  };
  if (
    next.visibility === VideoVisibility.RENT_BUY &&
    next.rentPriceCents === null &&
    next.buyPriceCents === null
  ) {
    throw new BadRequestException(
      'Rent or buy needs a rent price, a buy price, or both',
    );
  }
  return next;
}
