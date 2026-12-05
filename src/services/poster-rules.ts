import { BadRequestException } from '@nestjs/common';
import type { UpdatePosterDto } from 'src/dto/poster.dto';
import type { Poster, PosterItemKind } from 'src/entity/poster.entity';

export const MAX_POSTERS_PER_USER = 10;
export const MAX_POSTER_ITEMS = 30;
export const MAX_POSTER_NAME = 40;
/** The choices for how long each picture stays up. */
export const POSTER_SECONDS = [5, 10, 15, 30, 60] as const;
/** Pictures are a few MB; short videos can be more. */
export const POSTER_FILE_MAX_BYTES = 50 * 1024 * 1024;

/** A name trimmed and with runs of spaces made one, or null if it's empty or too long. */
export function cleanPosterName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name && name.length <= MAX_POSTER_NAME ? name : null;
}

/** "Poster 1", or the next number none of yours is called. */
export function defaultPosterName(taken: string[]): string {
  const names = new Set(taken.map((n) => n.toLowerCase()));
  for (let n = 1; ; n++) {
    if (!names.has(`poster ${n}`)) return `Poster ${n}`;
  }
}

/** What a file is on a poster, from its type; null if it's neither a picture nor a video. */
export function posterItemKind(
  mimetype: string | undefined,
): PosterItemKind | null {
  if (mimetype?.startsWith('image/')) return 'image';
  if (mimetype?.startsWith('video/')) return 'video';
  return null;
}

/** Throws a 400 for anything in a change that isn't the right shape. */
export function checkPosterUpdate(body: UpdatePosterDto): void {
  if (!body || typeof body !== 'object') {
    throw new BadRequestException('Send the changes as an object');
  }
  if (body.name !== undefined && cleanPosterName(body.name) === null) {
    throw new BadRequestException(
      `A name is 1 to ${MAX_POSTER_NAME} characters`,
    );
  }
  if (
    body.secondsPerPicture !== undefined &&
    !(POSTER_SECONDS as readonly unknown[]).includes(body.secondsPerPicture)
  ) {
    throw new BadRequestException(
      `secondsPerPicture is one of ${POSTER_SECONDS.join(', ')}`,
    );
  }
  for (const key of ['alternate', 'loop', 'onTv'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      throw new BadRequestException(`${key} is true or false`);
    }
  }
  if (
    body.itemIds !== undefined &&
    (!Array.isArray(body.itemIds) ||
      !body.itemIds.every((id) => typeof id === 'string') ||
      new Set(body.itemIds).size !== body.itemIds.length)
  ) {
    throw new BadRequestException(
      'itemIds is a list of picture ids, each once',
    );
  }
  if (
    body.currentItemId !== undefined &&
    body.currentItemId !== null &&
    typeof body.currentItemId !== 'string'
  ) {
    throw new BadRequestException('currentItemId is a picture id or null');
  }
}

/**
 * What the TV shows, from all of one person's posters (in the order they're listed): the poster
 * that's on the TV, and — when that poster has Alternate on — every poster with Alternate on and
 * at least one picture, which take turns. The one on the TV is in that list too, unless it has no
 * pictures. With Alternate off, or nothing on the TV, the list is empty.
 */
export function posterTvState(posters: Poster[]): {
  showing: Poster | null;
  rotation: Poster[];
} {
  const showing = posters.find((p) => p.onTv) ?? null;
  const rotation = showing?.alternate
    ? posters.filter((p) => p.alternate && p.items.length > 0)
    : [];
  return { showing, rotation };
}
