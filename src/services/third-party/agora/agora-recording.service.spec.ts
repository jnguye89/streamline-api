import { of } from 'rxjs';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { AgoraRecordingService } from './agora-recording.service';

describe('AgoraRecordingService: the saved video', () => {
  async function stop(stream: object | null) {
    const create = jest.fn(() => Promise.resolve({}));
    const deleteRecordingHls = jest.fn(() => Promise.resolve(0));
    const service = new AgoraRecordingService(
      { createBasicAuthToken: () => 'x' } as never,
      {
        post: () =>
          of({
            data: {
              serverResponse: {
                fileList: [{ fileName: 'videos/original/a.mp4' }],
              },
            },
          }),
      } as never,
      {
        getPodcast: () =>
          Promise.resolve({
            auth0UserId: 'auth0|me',
            resourceId: 'r',
            sid: 's',
            recordingUid: 1,
          }),
      } as never,
      { create } as never,
      {} as never,
      { findByChannelName: () => Promise.resolve(stream) } as never,
      { deleteRecordingHls } as never,
    );
    await service.stopRecording('c');
    expect(deleteRecordingHls).toHaveBeenCalledWith('videos/original/a.mp4');
    return create;
  }

  it('gets the same type and prices as the live', async () => {
    const chosen = {
      visibility: VideoVisibility.RENT_BUY,
      rentPriceCents: 299,
      buyPriceCents: null,
    };
    expect(
      await stop({ id: 3, status: 'ended', ...chosen }),
    ).toHaveBeenCalledWith({
      user: 'auth0|me',
      videoPath: 'videos/original/a.mp4',
      ...chosen,
    });
  });

  it('is left at the default when there is no stream (a call)', async () => {
    expect(await stop(null)).toHaveBeenCalledWith({
      user: 'auth0|me',
      videoPath: 'videos/original/a.mp4',
    });
  });
});
