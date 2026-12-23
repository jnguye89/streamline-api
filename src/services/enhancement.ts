import { VideoDto } from 'src/dto/video.dto';
import { VideoStatus } from 'src/entity/video.entity';

/** Where a video is on its way to being enhanced, as its owner sees it. */
export type Enhancement = 'none' | 'waiting' | 'running' | 'done' | 'failed';

/** The only place the worker looks for originals. */
export const ORIGINALS_PREFIX = 'videos/original/';

/** Queued or running for longer than this: the job is lost, so it can be tried again. */
export const ENHANCE_STALE_MS = 24 * 60 * 60 * 1000;

/** Undefined for a video the worker can't take. */
export function enhancementOf(
  video: VideoDto,
  now = Date.now(),
): Enhancement | undefined {
  if (video.processedPath) return 'done';
  if (!video.videoPath.startsWith(ORIGINALS_PREFIX)) return undefined;
  if (video.savingSince) return video.processWhenSaved ? 'waiting' : 'none';
  switch (video.status) {
    case VideoStatus.QUEUED:
    case VideoStatus.PROCESSING: {
      const asked = video.enhanceRequestedAt?.getTime() ?? 0;
      if (now - asked > ENHANCE_STALE_MS) return 'failed';
      return video.status === VideoStatus.QUEUED ? 'waiting' : 'running';
    }
    case VideoStatus.FAILED:
      return 'failed';
    default:
      return 'none';
  }
}
