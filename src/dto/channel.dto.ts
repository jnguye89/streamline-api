import { VideoDto } from './video.dto';

/** PATCH /channel/me. Anything left out stays as it is. */
export class UpdateChannelDto {
  enabled?: boolean;
  loop?: boolean;
  adBreaks?: boolean;
  autoAddFree?: boolean;
  subscribersOnly?: boolean;
  /** The whole list, in play order. */
  videoIds?: number[];
  /**
   * Lengths in seconds the app read from the owner's videos, by video id, for ones the API
   * doesn't know yet. Only fills in missing lengths; never replaces one.
   */
  durations?: Record<string, number>;
}

/** Your own channel, for setting it up. */
export interface MyChannelDto {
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
  /** Start over after the last video instead of moving on. */
  loop: boolean;
  subscribersOnly: boolean;
  adBreaks: boolean;
  totalSeconds: number;
  /** In play order, ready to play. */
  videos: VideoDto[];
}
