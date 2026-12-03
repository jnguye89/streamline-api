import { BadRequestException } from '@nestjs/common';
import { UpdateChannelDto } from 'src/dto/channel.dto';
import { VideoDto } from 'src/dto/video.dto';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

export const DEFAULT_LOOP_MIN_SECONDS = 6 * 60 * 60;
export const MAX_CHANNEL_VIDEOS = 500;
export const MAX_CHANNELS_PER_USER = 20;
export const MAX_CHANNEL_NUMBER = 999;
/** How many free numbers to suggest for a new channel. */
export const SUGGESTED_NUMBERS = 4;
const MAX_NAME_LENGTH = 20;
// Anything longer than this from the app is a misread, not a video.
const MAX_REPORTED_SECONDS = 48 * 60 * 60;

/** How long a channel must be before it can loop: CHANNEL_LOOP_MIN_SECONDS, else 6 h. */
export function loopMinSeconds(
  value: string | number | undefined | null,
): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0
    ? seconds
    : DEFAULT_LOOP_MIN_SECONDS;
}

type ChannelVideo = Pick<
  VideoDto,
  'id' | 'user' | 'visibility' | 'durationSeconds'
>;

/** Why a video can't be on this channel, or null if it can. */
export function channelBlocker(
  video: ChannelVideo,
  ownerId: string,
  subscribersOnly: boolean,
): string | null {
  if (video.user !== ownerId)
    return 'Only your own videos can be on your channel';
  if (video.visibility === VideoVisibility.PRIVATE) {
    return 'Private videos can’t be on a channel';
  }
  if (video.visibility === VideoVisibility.RENT_BUY) {
    return 'Rent or buy videos can’t be on a channel';
  }
  if (video.visibility === VideoVisibility.SUBSCRIBERS && !subscribersOnly) {
    return 'Subscriber videos need the channel to be subscribers only';
  }
  return null;
}

/** The videos that can play on the channel now, in its order. */
export function playableVideos<T extends ChannelVideo>(
  videos: T[],
  ownerId: string,
  subscribersOnly: boolean,
): T[] {
  return videos.filter(
    (video) => channelBlocker(video, ownerId, subscribersOnly) === null,
  );
}

/** Known lengths added up; unknown ones count as nothing. */
export function totalSeconds(videos: ChannelVideo[]): number {
  return videos.reduce((sum, video) => sum + (video.durationSeconds ?? 0), 0);
}

export function isFreeVisibility(visibility: VideoVisibility | undefined) {
  return (
    visibility === VideoVisibility.FREE ||
    visibility === VideoVisibility.FREE_ADS
  );
}

/** Checks the shape of an update; whether the videos may be on it is checked against the DB. */
export function checkUpdateShape(update: UpdateChannelDto | null | undefined) {
  if (!update || typeof update !== 'object') {
    throw new BadRequestException('Expected a channel update');
  }
  for (const key of [
    'enabled',
    'loop',
    'adBreaks',
    'autoAddFree',
    'subscribersOnly',
  ] as const) {
    if (update[key] !== undefined && typeof update[key] !== 'boolean') {
      throw new BadRequestException(`${key} must be true or false`);
    }
  }
  if (update.number !== undefined && !isChannelNumber(update.number)) {
    throw new BadRequestException(
      `A channel number is 1 to ${MAX_CHANNEL_NUMBER}`,
    );
  }
  if (update.videoIds !== undefined) {
    const ids = update.videoIds;
    if (
      !Array.isArray(ids) ||
      !ids.every((id) => Number.isInteger(id) && id > 0)
    ) {
      throw new BadRequestException('videoIds must be a list of video ids');
    }
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('A video can only be on a channel once');
    }
    if (ids.length > MAX_CHANNEL_VIDEOS) {
      throw new BadRequestException(
        `A channel can have up to ${MAX_CHANNEL_VIDEOS} videos`,
      );
    }
  }
}

/** The reported lengths that are believable, by video id. */
export function reportedDurations(
  durations: Record<string, number> | undefined,
): Map<number, number> {
  const result = new Map<number, number>();
  if (!durations || typeof durations !== 'object') return result;
  for (const [key, seconds] of Object.entries(durations)) {
    const id = Number(key);
    if (
      Number.isInteger(id) &&
      typeof seconds === 'number' &&
      Number.isFinite(seconds) &&
      seconds > 0 &&
      seconds <= MAX_REPORTED_SECONDS
    ) {
      result.set(id, seconds);
    }
  }
  return result;
}

/**
 * What a user's channels are called, before the number: the first run of letters in their name,
 * capitalized ("hashem27" → "Hashem"). "Channel" when there are no letters to go on.
 */
export function channelBaseName(username: string | null | undefined): string {
  const word = (username ?? '').match(/\p{L}+/u)?.[0] ?? '';
  if (!word) return 'Channel';
  const cut = word.slice(0, MAX_NAME_LENGTH);
  return cut[0].toUpperCase() + cut.slice(1).toLowerCase();
}

/** "Hashem 15" — or just the name for a channel that has no number yet. */
export function channelTitle(name: string, number: number | null): string {
  return number == null ? name : `${name} ${number}`;
}

/** A number someone typed: a whole number from 1 to 999. */
export function isChannelNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_CHANNEL_NUMBER
  );
}

/**
 * Free numbers to offer: the ones right after the user's own highest, so a new channel follows
 * on from theirs (14 → 15, 16, …); from 1 when they have none. Wraps around past 999.
 */
export function suggestNumbers(
  taken: Set<number>,
  own: number[],
  count = SUGGESTED_NUMBERS,
): number[] {
  const start = own.length ? Math.max(...own) + 1 : 1;
  const free: number[] = [];
  for (let i = 0; i < MAX_CHANNEL_NUMBER && free.length < count; i++) {
    const n = ((start - 1 + i) % MAX_CHANNEL_NUMBER) + 1;
    if (!taken.has(n)) free.push(n);
  }
  return free;
}
