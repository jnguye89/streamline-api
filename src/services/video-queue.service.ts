import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { VideoStatus } from 'src/entity/video.entity';
import { VideoRepository } from 'src/repositories/video.repository';
import { ENHANCE_STALE_MS, ORIGINALS_PREFIX } from './enhancement';

@Injectable()
export class VideoQueueService {
  constructor(
    @InjectQueue('video-processing')
    private readonly videoQueue: Queue,
    private readonly videoRepository: VideoRepository,
  ) {}

  /** Queues a video for enhancing, unless it's on its way already. */
  async enhance({
    id,
    videoPath,
  }: {
    id: number;
    videoPath: string;
  }): Promise<void> {
    const staleBefore = new Date(Date.now() - ENHANCE_STALE_MS);
    if (!(await this.videoRepository.claimForEnhancing(id, staleBefore))) {
      return;
    }
    try {
      await this.videoQueue.add(
        'process-video',
        {
          videoId: videoPath.slice(ORIGINALS_PREFIX.length),
          configs: { elevenLabs: true },
        },
        {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000,
          },
          removeOnComplete: true,
          removeOnFail: false,
        },
      );
    } catch (err) {
      // Not queued after all, so it can be asked for again.
      await this.videoRepository.updateProcessingStatus(
        videoPath,
        VideoStatus.FAILED,
      );
      throw err;
    }
  }
}
