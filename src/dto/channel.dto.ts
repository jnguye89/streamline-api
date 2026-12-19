import { VideoDto } from './video.dto';

/** PATCH /channel/me. Anything left out stays as it is. */
export class UpdateChannelDto {
  enabled?: boolean;
  loop?: boolean;
  adBreaks?: boolean;
  autoAddFree?: boolean;
  subscribersOnly?: boolean;
  /** A new number, 1 to 999; the name stays. Refused (409) when someone has it. */
  number?: number;
  /** The whole list, in play order. */
  videoIds?: number[];
  /**
   * Lengths in seconds the app read from the owner's videos, by video id, for ones the API
   * doesn't know yet. Only fills in missing lengths; never replaces one.
   */
  durations?: Record<string, number>;
}

/** POST /channel/mine. Left out: the first free number. */
export class CreateChannelDto {
  number?: number;
}

/** Your channels, and what they're called. */
export interface MyChannelsDto {
  /** The name before the number, e.g. "Hashem". */
  name: string;
  /** In number order. */
  channels: MyChannelDto[];
  /** How many a user can have. */
  max: number;
}

/** Numbers a new channel could have now. */
export interface FreeChannelNumbersDto {
  name: string;
  free: number[];
}

/** One of your channels, for setting it up. */
export interface MyChannelDto {
  /** Null only for GET /channel/me before you've saved anything. */
  id: number | null;
  name: string;
  number: number | null;
  /** "Hashem 15". */
  title: string;
  enabled: boolean;
  /** What you chose. */
  loop: boolean;
  /** Whether it actually loops: chosen, and long enough. */
  loopActive: boolean;
  adBreaks: boolean;
  autoAddFree: boolean;
  subscribersOnly: boolean;
  /** In play order; only videos that can be on it now. */
  videoIds: number[];
  /** Of the videos on it, counting only known lengths. */
  totalSeconds: number;
  /** How many of them the API doesn't know the length of. */
  missingDurations: number;
  /** How long it has to be before it can loop. */
  loopMinSeconds: number;
}

/** A channel as the watch page plays it. */
export interface ChannelDto {
  id: number;
  user: string;
  name: string;
  number: number | null;
  /** "Hashem 15". */
  title: string;
  /** Start over after the last video instead of moving on. */
  loop: boolean;
  subscribersOnly: boolean;
  adBreaks: boolean;
  totalSeconds: number;
  /** Subscribers only, and the viewer isn't subscribed: videos is then empty. */
  locked?: boolean;
  /** In play order, ready to play. */
  videos: VideoDto[];
}
