import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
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
  /** Every channel row, anyone's. */
  let all: Channel[];
  let removed: Channel | null;
  /** Who pays whom: subscriber id -> creator ids. */
  let paying: Record<string, string[]>;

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
      name: 'Hashem',
      number: 14,
      enabled: true,
      loop: false,
      adBreaks: false,
      autoAddFree: false,
      subscribersOnly: false,
      videoIds: [],
    } as unknown as Channel;
    saved = null;
    paying = {};
    hidden = { blockedUserIds: new Set(), reportedVideoIds: new Set() };
    minSeconds = undefined;
    const findByIds = (ids: number[]) =>
      Promise.resolve(ids.flatMap((id) => videos.filter((v) => v.id === id)));
    all = [channel];
    removed = null;
    let nextId = 100;
    const mine = () => all.filter((c) => c.userId === owner);
    service = new ChannelService(
      {
        findOrNew: () => Promise.resolve(channel),
        findByUser: () => Promise.resolve(channel),
        findAllByUser: (userId: string) =>
          Promise.resolve(all.filter((c) => c.userId === userId)),
        findMine: (userId: string, id: number) =>
          Promise.resolve(mine().find((c) => c.id === id) ?? null),
        newChannel: (userId: string, name: string, number: number | null) =>
          ({
            userId,
            name,
            number,
            enabled: false,
            loop: false,
            adBreaks: false,
            autoAddFree: false,
            subscribersOnly: false,
            videoIds: [],
          }) as unknown as Channel,
        takenNumbers: (name: string) =>
          Promise.resolve(
            new Set(all.filter((c) => c.name === name).map((c) => c.number)),
          ),
        findEnabled: () => Promise.resolve(channel.enabled ? [channel] : []),
        save: (c: Channel) => {
          if (!c.id) {
            c.id = nextId++;
            all.push(c);
          }
          saved = { ...c } as Channel;
          return Promise.resolve(c);
        },
        remove: (c: Channel) => {
          removed = c;
          all = all.filter((x) => x !== c);
          return Promise.resolve();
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
        subscribedTo: (viewer: string | undefined, creators: string[]) =>
          Promise.resolve(
            new Set(
              creators.filter(
                (c) => viewer && (paying[viewer] ?? []).includes(c),
              ),
            ),
          ),
      } as never,
      { get: () => minSeconds } as never,
      {
        getAuth0User: () => Promise.resolve({ username: 'hashem27' }),
      } as never,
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

    it('leaves out a recording that is still saving, keeping it on the list', async () => {
      videos[0].savingSince = new Date();
      const [feed] = await service.getFeed();
      expect(feed.videos.map((v) => v.id)).toEqual([2]);
      expect((await service.getMine(owner)).videoIds).toEqual([2, 1]);
    });

    it('leaves out blocked owners and reported videos', async () => {
      hidden.reportedVideoIds.add(2);
      const [feed] = await service.getFeed('auth0|viewer');
      expect(feed.videos.map((v) => v.id)).toEqual([1]);
      hidden.blockedUserIds.add(owner);
      await expect(service.getFeed('auth0|viewer')).resolves.toEqual([]);
    });

    describe('subscribers only', () => {
      const fan = 'auth0|fan';
      beforeEach(() => {
        channel.subscribersOnly = true;
        channel.videoIds = [3, 1];
        paying = { [fan]: [owner] };
      });

      it.each([undefined, 'auth0|stranger'])(
        'is left out of the feed for %s',
        async (who) => {
          await expect(service.getFeed(who)).resolves.toEqual([]);
        },
      );

      it.each([undefined, 'auth0|stranger'])(
        'shows locked, with nothing to play, on the profile for %s',
        async (who) => {
          await expect(service.getForUser(owner, who)).resolves.toMatchObject({
            id: 9,
            subscribersOnly: true,
            locked: true,
            videos: [],
          });
        },
      );

      it.each([fan, owner])('plays for %s', async (who) => {
        const [feed] = await service.getFeed(who);
        expect(feed.videos.map((v) => v.id)).toEqual([3, 1]);
        const mine = await service.getForUser(owner, who);
        expect(mine?.locked).toBeUndefined();
        expect(mine?.videos.map((v) => v.videoPath)).toEqual([
          'signed:3.mp4',
          'signed:1.mp4',
        ]);
      });
    });
  });

  describe('many channels', () => {
    it('lists yours by number, named after you', async () => {
      all.push({ ...channel, id: 3, number: 11 } as Channel);
      const list = await service.listMine(owner);
      expect(list.name).toBe('Hashem');
      expect(list.channels.map((c) => c.title)).toEqual([
        'Hashem 11',
        'Hashem 14',
      ]);
    });

    it('numbers a channel made before numbers', async () => {
      channel.name = '';
      channel.number = null;
      const list = await service.listMine(owner);
      expect(list.channels[0]).toMatchObject({
        name: 'Hashem',
        number: 1,
        title: 'Hashem 1',
      });
    });

    it('offers the numbers after your highest, skipping taken ones', async () => {
      all.push({
        id: 50,
        userId: 'auth0|other',
        name: 'Hashem',
        number: 16,
      } as Channel);
      await expect(service.freeNumbers(owner)).resolves.toEqual({
        name: 'Hashem',
        free: [15, 17, 18, 19],
      });
    });

    it('makes a new channel, off and empty, with the number asked for', async () => {
      const made = await service.create(owner, { number: 15 });
      expect(made).toMatchObject({
        title: 'Hashem 15',
        enabled: false,
        videoIds: [],
      });
      expect(made.id).toEqual(expect.any(Number));
    });

    it('takes the next free number when none is asked for', async () => {
      await expect(service.create(owner, {})).resolves.toMatchObject({
        number: 15,
      });
    });

    it('refuses a taken number and says which is free', async () => {
      all.push({
        id: 50,
        userId: 'auth0|other',
        name: 'Hashem',
        number: 15,
      } as Channel);
      await expect(service.create(owner, { number: 15 })).rejects.toThrow(
        new ConflictException('Hashem 15 is taken. Hashem 16 is free.'),
      );
      await expect(
        service.create(owner, { number: 14 }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it.each([0, 1000, 2.5, '7'])('refuses %p as a number', async (number) => {
      await expect(
        service.create(owner, { number: number as number }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('changes only the channel asked for', async () => {
      const made = await service.create(owner, { number: 15 });
      await service.updateOne(owner, made.id as number, {
        enabled: true,
        videoIds: [2],
      });
      expect(all.find((c) => c.id === made.id)).toMatchObject({
        enabled: true,
        videoIds: [2],
      });
      expect(channel.videoIds).toEqual([]);
    });

    it('won’t touch someone else’s channel', async () => {
      all.push({
        id: 50,
        userId: 'auth0|other',
        name: 'Sam',
        number: 1,
        videoIds: [],
      } as unknown as Channel);
      await expect(
        service.updateOne(owner, 50, { enabled: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.remove(owner, 50)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(removed).toBeNull();
    });

    it('deletes one of yours', async () => {
      await service.remove(owner, 9);
      expect(removed).toBe(channel);
    });

    it('gives a channel a new number, keeping its name and videos', async () => {
      channel.videoIds = [1];
      await expect(
        service.updateOne(owner, 9, { number: 340 }),
      ).resolves.toMatchObject({
        title: 'Hashem 340',
        videoIds: [1],
      });
    });

    it('won’t give a channel a number someone has', async () => {
      all.push({
        id: 50,
        userId: 'auth0|other',
        name: 'Hashem',
        number: 340,
      } as Channel);
      await expect(
        service.updateOne(owner, 9, { number: 340 }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(channel.number).toBe(14);
    });

    it('keeping the same number is no change', async () => {
      await expect(
        service.updateOne(owner, 9, { number: 14 }),
      ).resolves.toMatchObject({
        title: 'Hashem 14',
      });
    });

    it.each([0, 1000, 3.5])('refuses %p as a new number', async (number) => {
      await expect(
        service.updateOne(owner, 9, { number }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
