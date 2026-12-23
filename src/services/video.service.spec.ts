import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { VideoDto } from 'src/dto/video.dto';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { VideoRepository } from 'src/repositories/video.repository';
import { VideoService } from './video.service';

describe('VideoService: who can watch', () => {
  const owner = 'auth0|owner';
  let video: VideoDto;
  let repo: {
    findByIds: jest.Mock;
    updateVisibility: jest.Mock;
    findAllByUserId: jest.Mock;
    findFeedIds: jest.Mock;
    isPathOwnedByAnother: jest.Mock;
    create: jest.Mock;
    processWhenSaved: jest.Mock;
    findByVideoPath: jest.Mock;
  };
  let channels: { syncVideo: jest.Mock; removeVideo: jest.Mock };
  let feed: {
    addVideo: jest.Mock;
    removeVideo: jest.Mock;
    seedMasterSet: jest.Mock;
    popRandom: jest.Mock;
    popRandomUnseen: jest.Mock;
  };
  let service: VideoService;
  let queue: { enhance: jest.Mock };
  /** Who pays whom: subscriber id -> creator ids. */
  let paying: Record<string, string[]>;
  let subscriptions: { subscribedCreatorIds: jest.Mock };

  beforeEach(() => {
    paying = {};
    subscriptions = {
      subscribedCreatorIds: jest.fn((fan: string, creators: string[]) =>
        Promise.resolve(
          new Set(creators.filter((c) => (paying[fan] ?? []).includes(c))),
        ),
      ),
    };
    video = {
      id: 7,
      user: owner,
      videoPath: 'a.mp4',
      visibility: VideoVisibility.FREE,
      rentPriceCents: null,
      buyPriceCents: null,
    };
    repo = {
      findByIds: jest.fn(() => Promise.resolve([video])),
      updateVisibility: jest.fn(() => Promise.resolve()),
      findAllByUserId: jest.fn(() => Promise.resolve([video])),
      findFeedIds: jest.fn(() => Promise.resolve([1, 2])),
      isPathOwnedByAnother: jest.fn(() => Promise.resolve(false)),
      create: jest.fn(() => Promise.resolve(video)),
      processWhenSaved: jest.fn(() => Promise.resolve(!!video.savingSince)),
      findByVideoPath: jest.fn(() => Promise.resolve({})),
    };
    channels = {
      syncVideo: jest.fn(() => Promise.resolve()),
      removeVideo: jest.fn(() => Promise.resolve()),
    };
    feed = {
      addVideo: jest.fn(() => Promise.resolve()),
      removeVideo: jest.fn(() => Promise.resolve()),
      seedMasterSet: jest.fn(() => Promise.resolve()),
      popRandom: jest.fn(() => Promise.resolve([7])),
      popRandomUnseen: jest.fn(() => Promise.resolve([7])),
    };
    queue = { enhance: jest.fn(() => Promise.resolve()) };
    service = new VideoService(
      {
        getSignedUrl: (key: string) => Promise.resolve(`signed:${key}`),
      } as never,
      repo as unknown as VideoRepository,
      {
        findByUserAndVideoIds: () => Promise.resolve([]),
        findMostRecentByUser: () =>
          Promise.resolve({ videoId: 7, timestamp: 3 }),
      } as never,
      { findLikedVideoIds: () => Promise.resolve([]) } as never,
      feed as never,
      { getCached: () => Promise.resolve([]) } as never,
      {
        hiddenFor: () =>
          Promise.resolve({
            blockedUserIds: new Set(),
            reportedVideoIds: new Set(),
          }),
      } as never,
      channels as never,
      subscriptions as never,
      queue as never,
    );
  });

  describe('a private video', () => {
    const other = 'auth0|other';
    beforeEach(() => {
      video.visibility = VideoVisibility.PRIVATE;
    });

    it.each([undefined, other])('does not exist for viewer %s', async (who) => {
      await expect(service.getVideoById(7, who)).resolves.toBeNull();
      await expect(service.getDbVideosByUserId(owner, who)).resolves.toEqual(
        [],
      );
      await expect(service.getAllVideos(who)).resolves.toEqual([]);
    });

    it('is not resumed by someone who was watching it', async () => {
      await expect(service.getContinueWatching(other)).resolves.toBeNull();
    });

    it('is there for its owner, except in the public feed', async () => {
      await expect(service.getVideoById(7, owner)).resolves.toMatchObject({
        id: 7,
        videoPath: 'signed:a.mp4',
      });
      await expect(
        service.getDbVideosByUserId(owner, owner),
      ).resolves.toHaveLength(1);
      await expect(service.getContinueWatching(owner)).resolves.toMatchObject({
        id: 7,
      });
      await expect(service.getAllVideos(owner)).resolves.toEqual([]);
    });

    it('can be opened by an admin judging a report', async () => {
      const before = process.env.ADMIN_USER_IDS;
      process.env.ADMIN_USER_IDS = 'auth0|admin';
      try {
        await expect(
          service.getVideoById(7, 'auth0|admin'),
        ).resolves.toMatchObject({ id: 7 });
      } finally {
        if (before === undefined) delete process.env.ADMIN_USER_IDS;
        else process.env.ADMIN_USER_IDS = before;
      }
    });

    it('leaves the feed, and comes back when it stops being private', async () => {
      await service.setVisibility(7, owner, {
        visibility: VideoVisibility.PRIVATE,
      });
      expect(feed.removeVideo).toHaveBeenCalledWith(7);
      expect(feed.addVideo).not.toHaveBeenCalled();
      await service.setVisibility(7, owner, {
        visibility: VideoVisibility.FREE,
      });
      expect(feed.addVideo).toHaveBeenCalledWith(7);
    });

    it('is not put back in the feed by posting its file again', async () => {
      await service.uploadVideoToDb({ user: owner, videoPath: 'a.mp4' });
      expect(feed.addVideo).not.toHaveBeenCalled();
    });
  });

  describe('enhancing', () => {
    beforeEach(() => {
      video.videoPath = 'videos/original/a.mp4';
    });

    it('queues the owner’s video', async () => {
      await expect(service.enhance(7, owner)).resolves.toBe('waiting');
      expect(queue.enhance).toHaveBeenCalledWith({
        id: 7,
        videoPath: 'videos/original/a.mp4',
      });
    });

    it('waits for the file of one that is still saving', async () => {
      video.savingSince = new Date();
      await expect(service.enhance(7, owner)).resolves.toBe('waiting');
      expect(repo.processWhenSaved).toHaveBeenCalledWith(7);
      expect(queue.enhance).not.toHaveBeenCalled();
    });

    it('leaves one that is enhanced already', async () => {
      video.processedPath = 'videos/processed/a.mp4';
      await expect(service.enhance(7, owner)).resolves.toBe('done');
      expect(queue.enhance).not.toHaveBeenCalled();
    });

    it('is for the owner only, and so is how far it is', async () => {
      await expect(service.enhance(7, 'auth0|other')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(await service.getVideoById(7, owner)).toMatchObject({
        enhancement: 'none',
      });
      expect(await service.getVideoById(7, 'auth0|other')).not.toHaveProperty(
        'enhancement',
      );
    });
  });

  describe('a recording that is still saving', () => {
    beforeEach(() => {
      video.savingSince = new Date();
    });

    it('is only there for its owner, with nothing to play', async () => {
      expect(await service.getVideoById(7, 'auth0|other')).toBeNull();
      expect(await service.getDbVideosByUserId(owner)).toEqual([]);
      expect(await service.getDbVideosByUserId(owner, owner)).toMatchObject([
        { id: 7, videoPath: '' },
      ]);
      feed.popRandom.mockResolvedValue([7]);
      expect(await service.getAllVideos()).toEqual([]);
    });

    it('can already be given who can watch', async () => {
      await service.setVisibility(7, owner, {
        visibility: VideoVisibility.SUBSCRIBERS,
      });
      expect(repo.updateVisibility).toHaveBeenCalled();
    });
  });

  describe('a Subscribers video', () => {
    const fan = 'auth0|fan';
    const stranger = 'auth0|stranger';
    beforeEach(() => {
      video.visibility = VideoVisibility.SUBSCRIBERS;
      video.processedPath = 'a.m3u8';
      paying = { [fan]: [owner] };
    });

    it.each([undefined, stranger])(
      'is listed locked, without links, for %s',
      async (who) => {
        const locked = { id: 7, videoPath: '', locked: true };
        await expect(service.getVideoById(7, who)).resolves.toMatchObject(
          locked,
        );
        await expect(service.getVideoById(7, who)).resolves.not.toHaveProperty(
          'processedPath',
        );
        const [listed] = await service.getDbVideosByUserId(owner, who);
        expect(listed).toMatchObject(locked);
        expect(listed).not.toHaveProperty('processedPath');
      },
    );

    it('stays out of the feed and continue watching for non-subscribers', async () => {
      await expect(service.getAllVideos(stranger)).resolves.toEqual([]);
      await expect(service.getAllVideos()).resolves.toEqual([]);
      await expect(service.getContinueWatching(stranger)).resolves.toBeNull();
    });

    it.each([fan, owner])('plays for %s', async (who) => {
      await expect(service.getVideoById(7, who)).resolves.toMatchObject({
        videoPath: 'signed:a.mp4',
        processedPath: 'signed:a.m3u8',
      });
      await expect(service.getVideoById(7, who)).resolves.not.toHaveProperty(
        'locked',
      );
      await expect(
        service.getDbVideosByUserId(owner, who),
      ).resolves.toMatchObject([{ videoPath: 'signed:a.mp4' }]);
      await expect(service.getContinueWatching(who)).resolves.toMatchObject({
        id: 7,
      });
    });

    it('is in a subscriber’s feed', async () => {
      await expect(service.getAllVideos(fan)).resolves.toMatchObject([
        { id: 7, videoPath: 'signed:a.mp4' },
      ]);
    });

    it('doesn’t ask about subscriptions signed out, or for your own videos', async () => {
      await service.getDbVideosByUserId(owner);
      await service.getDbVideosByUserId(owner, owner);
      expect(subscriptions.subscribedCreatorIds).not.toHaveBeenCalled();
    });
  });

  it.each(
    Object.values(VideoVisibility).filter(
      (v) => v !== VideoVisibility.PRIVATE && v !== VideoVisibility.SUBSCRIBERS,
    ),
  )('everyone can still watch %s', async (visibility) => {
    video.visibility = visibility;
    await expect(service.getVideoById(7)).resolves.toMatchObject({ id: 7 });
    await expect(service.getDbVideosByUserId(owner)).resolves.toHaveLength(1);
    await expect(service.getAllVideos()).resolves.toHaveLength(1);
  });

  describe('and the owner’s channel', () => {
    it('hears about a change of who can watch', async () => {
      await service.setVisibility(7, owner, {
        visibility: VideoVisibility.PRIVATE,
      });
      expect(channels.syncVideo).toHaveBeenCalledWith(
        owner,
        7,
        VideoVisibility.PRIVATE,
        VideoVisibility.FREE,
      );
    });

    it('hears about a new upload, but not the same file posted again', async () => {
      await service.uploadVideoToDb({ user: owner, videoPath: 'a.mp4' });
      expect(channels.syncVideo).toHaveBeenCalledWith(
        owner,
        7,
        VideoVisibility.FREE,
        undefined,
      );
      channels.syncVideo.mockClear();
      repo.findByVideoPath.mockResolvedValue(video);
      await service.uploadVideoToDb({ user: owner, videoPath: 'a.mp4' });
      expect(channels.syncVideo).not.toHaveBeenCalled();
    });
  });

  it('refuses a file that belongs to another video', async () => {
    repo.isPathOwnedByAnother.mockResolvedValue(true);
    await expect(
      service.uploadVideoToDb({ user: 'auth0|other', videoPath: 'a.mp4' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it.each([undefined, '', { like: '%' }])(
    'refuses the upload key %p',
    async (key) => {
      await expect(
        service.uploadVideoToDb({ user: owner, videoPath: key as string }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it.each(
    Object.values(VideoVisibility).filter(
      (v) => v !== VideoVisibility.RENT_BUY,
    ),
  )('sets %s', async (visibility) => {
    await expect(
      service.setVisibility(7, owner, { visibility }),
    ).resolves.toEqual({
      id: 7,
      visibility,
      rentPriceCents: null,
      buyPriceCents: null,
    });
    expect(repo.updateVisibility).toHaveBeenCalledTimes(1);
  });

  it.each([
    [299, 999],
    [299, null],
    [null, 999],
  ])('sets rent or buy at %s / %s', async (rentPriceCents, buyPriceCents) => {
    const update = {
      visibility: VideoVisibility.RENT_BUY,
      rentPriceCents,
      buyPriceCents,
    };
    await expect(service.setVisibility(7, owner, update)).resolves.toEqual({
      id: 7,
      ...update,
    });
  });

  it('keeps prices that are left out, so switching back remembers them', async () => {
    video.rentPriceCents = 199;
    video.buyPriceCents = 1499;
    await expect(
      service.setVisibility(7, owner, { visibility: VideoVisibility.PRIVATE }),
    ).resolves.toMatchObject({ rentPriceCents: 199, buyPriceCents: 1499 });
  });

  it('needs at least one price for rent or buy', async () => {
    await expect(
      service.setVisibility(7, owner, { visibility: VideoVisibility.RENT_BUY }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.updateVisibility).not.toHaveBeenCalled();
  });

  it.each([0, -5, 2.5, 100_001, '299', NaN])(
    'rejects the price %p',
    async (price) => {
      await expect(
        service.setVisibility(7, owner, {
          visibility: VideoVisibility.RENT_BUY,
          rentPriceCents: price as number,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repo.updateVisibility).not.toHaveBeenCalled();
    },
  );

  it('rejects an unknown type or an empty body', async () => {
    for (const body of [{ visibility: 'secret' }, undefined]) {
      await expect(
        service.setVisibility(7, owner, body as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('is for the owner only', async () => {
    await expect(
      service.setVisibility(7, 'auth0|other', {
        visibility: VideoVisibility.FREE,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.updateVisibility).not.toHaveBeenCalled();
  });

  it('says so when the video is gone', async () => {
    repo.findByIds.mockResolvedValue([]);
    await expect(
      service.setVisibility(7, owner, { visibility: VideoVisibility.FREE }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
