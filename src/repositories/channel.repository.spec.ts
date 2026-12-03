import { Channel } from 'src/entity/channel.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { ChannelRepository } from './channel.repository';

describe('ChannelRepository.syncVideo', () => {
  const owner = 'auth0|owner';
  let channel: Channel;
  let repo: ChannelRepository;

  beforeEach(() => {
    channel = {
      userId: owner,
      autoAddFree: true,
      subscribersOnly: false,
      videoIds: [1, 2],
    } as unknown as Channel;
    repo = new ChannelRepository({
      find: () => Promise.resolve([channel]),
      save: (c: Channel) => Promise.resolve(c),
    } as never);
  });

  it.each([VideoVisibility.PRIVATE, VideoVisibility.RENT_BUY])(
    'takes a video off when it becomes %s',
    async (visibility) => {
      await repo.syncVideo(owner, 2, visibility, VideoVisibility.FREE);
      expect(channel.videoIds).toEqual([1]);
    },
  );

  it('adds a video that just became free, when asked to', async () => {
    await repo.syncVideo(
      owner,
      3,
      VideoVisibility.FREE,
      VideoVisibility.RENT_BUY,
    );
    expect(channel.videoIds).toEqual([1, 2, 3]);
  });

  it('keeps every one of the user’s channels in step', async () => {
    const second = {
      userId: owner,
      autoAddFree: false,
      subscribersOnly: true,
      videoIds: [2, 5],
    } as unknown as Channel;
    repo = new ChannelRepository({
      find: () => Promise.resolve([channel, second]),
      save: (c: Channel) => Promise.resolve(c),
    } as never);
    await repo.syncVideo(
      owner,
      2,
      VideoVisibility.PRIVATE,
      VideoVisibility.FREE,
    );
    expect(channel.videoIds).toEqual([1]);
    expect(second.videoIds).toEqual([5]);
    await repo.removeVideo(owner, 5);
    expect(second.videoIds).toEqual([]);
  });
});
