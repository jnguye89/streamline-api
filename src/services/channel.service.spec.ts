import { BadRequestException } from '@nestjs/common';
import { VideoDto } from 'src/dto/video.dto';
import { Channel } from 'src/entity/channel.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { ChannelService } from './channel.service';

const owner = 'auth0|owner';
const HOUR = 3600;

describe('ChannelService', () => {
  let videos: VideoDto[];
  let channel: Channel;
  let saved: Channel | null;
  let hidden: {
    blockedUserIds: Set<string>;
    reportedVideoIds: Set<number>;
  };
  let minSeconds: string | undefined;
  let service: ChannelService;

  const make = (
    id: number,
    visibility: VideoVisibility,
    durationSeconds: number | null,
  ): VideoDto => ({
    id,
    user: owner,
    videoPath: `${id}.mp4`,
    visibility,
    durationSeconds,
  });

  beforeEach(() => {
    videos = [
      make(1, VideoVisibility.FREE, 4 * HOUR),
      make(2, VideoVisibility.FREE_ADS, 1 * HOUR),
      make(3, VideoVisibility.SUBSCRIBERS, 2 * HOUR),
      make(4, VideoVisibility.PRIVATE, 9 * HOUR),
      make(5, VideoVisibility.RENT_BUY, 9 * HOUR),
    ];
    channel = {
      id: 9,
      userId: owner,
      enabled: true,
      loop: false,
      adBreaks: false,
      autoAddFree: false,
      subscribersOnly: false,
      videoIds: [],
    } as unknown as Channel;
    saved = null;
    hidden = { blockedUserIds: new Set(), reportedVideoIds: new Set() };
    minSeconds = undefined;
    const findByIds = (ids: number[]) =>
      Promise.resolve(ids.flatMap((id) => videos.filter((v) => v.id === id)));
    service = new ChannelService(
      {
        findOrNew: () => Promise.resolve(channel),
        findByUser: () => Promise.resolve(channel),
        findEnabled: () => Promise.resolve(channel.enabled ? [channel] : []),
        save: (c: Channel) => {
          saved = { ...c } as Channel;
          return Promise.resolve(c);
        },
      } as never,
      {
        findByIds,
        fillMissingDurations: jest.fn(() => Promise.resolve()),
      } as never,
      { hiddenFor: () => Promise.resolve(hidden) } as never,
      {
        withPlaybackUrls: (v: VideoDto) =>
          Promise.resolve({ ...v, videoPath: `signed:${v.videoPath}` }),
      } as never,
      { get: () => minSeconds } as never,
    );
  });

  it('saves the videos in the order given', async () => {
    const mine = await service.update(owner, { videoIds: [2, 1] });
    expect(saved?.videoIds).toEqual([2, 1]);
    expect(mine.videoIds).toEqual([2, 1]);
    expect(mine.totalSeconds).toBe(5 * HOUR);
    expect(mine.loopMinSeconds).toBe(6 * HOUR);
  });

  it.each([4, 5])('refuses a private or rent/buy video (%i)', async (id) => {
    await expect(
      service.update(owner, { videoIds: [1, id] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(saved).toBeNull();
  });

  it('takes a subscriber video only on a subscribers-only channel', async () => {
    await expect(
      service.update(owner, { videoIds: [3] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.update(owner, { videoIds: [3], subscribersOnly: true }),
    ).resolves.toMatchObject({ videoIds: [3], subscribersOnly: true });
  });

  it('won’t open a channel with subscriber videos on it to everyone', async () => {
    channel.subscribersOnly = true;
    channel.videoIds = [1, 3];
    await expect(
      service.update(owner, { subscribersOnly: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.update(owner, { subscribersOnly: false, videoIds: [1] }),
    ).resolves.toMatchObject({ subscribersOnly: false, videoIds: [1] });
  });

  it('loops only once there’s 6 h of video', async () => {
    await expect(
      service.update(owner, { videoIds: [1, 2], loop: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.update(owner, {
        videoIds: [1, 2, 3],
        subscribersOnly: true,
        loop: true,
      }),
    ).resolves.toMatchObject({ loop: true, loopActive: true });
  });

  it('uses the configured loop length', async () => {
    minSeconds = String(5 * HOUR);
    await expect(
      service.update(owner, { videoIds: [1, 2], loop: true }),
    ).resolves.toMatchObject({ loopActive: true, loopMinSeconds: 5 * HOUR });
  });

  it('keeps the loop choice but stops looping when it gets too short', async () => {
    channel.loop = true;
    channel.videoIds = [1, 2, 3];
    channel.subscribersOnly = true;
    await expect(
      service.update(owner, { videoIds: [1] }),
    ).resolves.toMatchObject({ loop: true, loopActive: false });
  });

  describe('on the watch page', () => {
    beforeEach(() => {
      // 4 is private and 5 rent/buy: neither plays, even if stored.
      channel.videoIds = [2, 4, 5, 1];
    });

    it('plays what may be on it, ready to play', async () => {
      const [feed] = await service.getFeed();
      expect(feed.videos.map((v) => v.id)).toEqual([2, 1]);
      expect(feed.videos[0].videoPath).toBe('signed:2.mp4');
      expect(feed.loop).toBe(false);
    });

    it('is not there when off, or with nothing to play', async () => {
      channel.enabled = false;
      await expect(service.getFeed()).resolves.toEqual([]);
      channel.enabled = true;
      channel.videoIds = [4];
      await expect(service.getFeed()).resolves.toEqual([]);
    });

    it('leaves out blocked owners and reported videos', async () => {
      hidden.reportedVideoIds.add(2);
      const [feed] = await service.getFeed('auth0|viewer');
      expect(feed.videos.map((v) => v.id)).toEqual([1]);
      hidden.blockedUserIds.add(owner);
      await expect(service.getFeed('auth0|viewer')).resolves.toEqual([]);
    });
  });
});
