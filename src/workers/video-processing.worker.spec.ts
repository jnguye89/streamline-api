import { VideoStatus } from 'src/entity/video.entity';
import { VideoProcessingProcessor } from './video-processing.worker';

describe('VideoProcessingProcessor: a failed try', () => {
  it.each([
    ['waits for the next one', undefined, VideoStatus.QUEUED],
    ['is final once there are none left', 123, VideoStatus.FAILED],
  ])('%s', async (_, finishedOn, status) => {
    const updateProcessingStatus = jest.fn(() => Promise.resolve());
    const worker = new VideoProcessingProcessor(
      { updateProcessingStatus } as never,
      {} as never,
    );
    await worker.onFailed({ data: { videoId: 'a.mp4' }, finishedOn } as never);
    expect(updateProcessingStatus).toHaveBeenCalledWith(
      'videos/original/a.mp4',
      status,
    );
  });
});
