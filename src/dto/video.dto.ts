import { VideoStatus } from 'src/entity/video.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

export type VideoSource = 'S3' | 'YOUTUBE';

export class VideoDto {
  user!: string;
  videoPath!: string;
  id?: number;
  processedPath?: string;
  status?: VideoStatus;
  resumeTimestamp?: number;
  viewCount?: number;
  likeCount?: number;
  liked?: boolean;
  source?: VideoSource;
  title?: string;
  visibility?: VideoVisibility;
  rentPriceCents?: number | null;
  buyPriceCents?: number | null;
  thumbnailUrl?: string;
  /** Seconds; null until it's been read. */
  durationSeconds?: number | null;
  /**
   * A Subscribers video for someone not subscribed: listed, but videoPath is empty and there's
   * no processedPath, so it can't be played.
   */
  locked?: boolean;
  /** Set only for source: 'YOUTUBE' entries, which have no DB id. */
  externalId?: string;
  /** Set only for source: 'YOUTUBE' entries — link to the video on youtube.com, for a "watch on YouTube" link. videoPath is the embeddable URL to actually play it. */
  watchUrl?: string;
}

/** A price left out is kept; null takes that option away. */
export class UpdateVideoVisibilityDto {
  visibility!: VideoVisibility;
  rentPriceCents?: number | null;
  buyPriceCents?: number | null;
}

export interface VideoVisibilityDto {
  id: number;
  visibility: VideoVisibility;
  rentPriceCents: number | null;
  buyPriceCents: number | null;
}
