import { VideoDto } from 'src/dto/video.dto';
import { VideoStatus } from 'src/entity/video.entity';
import { VideoQueueService } from './video-queue.service';
import { ENHANCE_STALE_MS, enhancementOf } from './enhancement';

describe('enhancementOf', () => {
  const now = Date.now();
  const video = (extra: Partial<VideoDto>): VideoDto => ({
    user: 'me',
    videoPath: 'videos/original/a.mp4',
    status: VideoStatus.PENDING,
    enhanceRequestedAt: new Date(now),
    ...extra,
  });

  it.each<[string | undefined, Partial<VideoDto>]>([
    ['none', {}],
    ['waiting', { status: VideoStatus.QUEUED }],
    ['running', { status: VideoStatus.PROCESSING }],
    ['failed', { status: VideoStatus.FAILED }],
    ['done', { processedPath: 'p.mp4', status: VideoStatus.COMPLETED }],
    ['none', { savingSince: new Date() }],
    ['waiting', { savingSince: new Date(), processWhenSaved: true }],
    // Lost jobs can be tried again, also ones from before this was tracked.
    [
      'failed',
      {
        status: VideoStatus.QUEUED,
        enhanceRequestedAt: new Date(now - ENHANCE_STALE_MS - 1),
      },
    ],
    ['failed', { status: VideoStatus.PROCESSING, enhanceRequestedAt: null }],
    // Nowhere the worker looks.
    [undefined, { videoPath: 'uploads/wowza/a.mp4' }],
  ])('is %s for %p', (expected, extra) => {
    expect(enhancementOf(video(extra), now)).toBe(expected);
  });
});

describe('VideoQueueService', () => {
  function setUp(claimed: boolean, add = jest.fn(() => Promise.resolve())) {
    const repo = {
      claimForEnhancing: jest.fn(() => Promise.resolve(claimed)),
      updateProcessingStatus: jest.fn(() => Promise.resolve()),
    };
    return {
      add,
      repo,
      service: new VideoQueueService({ add } as never, repo as never),
    };
  }
  const video = { id: 7, videoPath: 'videos/original/a.mp4' };

  it('queues a video by its file name', async () => {
    const { service, add } = setUp(true);
    await service.enhance(video);
    expect(add).toHaveBeenCalledWith(
      'process-video',
      expect.objectContaining({ videoId: 'a.mp4' }),
      expect.anything(),
    );
  });

  it('doesn’t queue one that is on its way', async () => {
    const { service, add } = setUp(false);
    await service.enhance(video);
    expect(add).not.toHaveBeenCalled();
  });

  it('lets it be tried again when the queue is down', async () => {
    const { service, repo } = setUp(
      true,
      jest.fn(() => Promise.reject(new Error('redis down'))),
    );
    await expect(service.enhance(video)).rejects.toThrow('redis down');
    expect(repo.updateProcessingStatus).toHaveBeenCalledWith(
      video.videoPath,
      VideoStatus.FAILED,
    );
  });
});
