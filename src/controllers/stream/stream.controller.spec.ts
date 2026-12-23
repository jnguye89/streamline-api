import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserDto } from 'src/dto/user.dto';
import { LiveAudience } from 'src/enums/live-audience.enum';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import StreamController from './stream.controller';

describe('StreamController: who can watch', () => {
  const me = { userId: 'auth0|me' } as UserDto;
  let stream: Record<string, unknown>;
  let save: jest.Mock;
  let controller: StreamController;
  let saved: LiveAudience;
  let start: jest.Mock;
  let startRecording: jest.Mock;

  beforeEach(() => {
    stream = {
      status: 'created',
      user: { auth0UserId: 'auth0|me', agoraUserId: 1 },
      visibility: VideoVisibility.FREE,
      rentPriceCents: null,
      buyPriceCents: null,
    };
    saved = LiveAudience.FREE;
    startRecording = jest.fn();
    start = jest.fn(() => Promise.resolve([]));
    save = jest.fn(() => Promise.resolve(stream));
    controller = new StreamController(
      {} as never,
      {} as never,
      { findByChannelName: () => Promise.resolve(stream), save } as never,
      {
        getResourceId: jest.fn(),
        startRecording,
        stopRecording: () => Promise.resolve({ filename: 'a.mp4', videoId: 7 }),
      } as never,
      {
        assertCanGoLive: jest.fn(),
        getLiveSettings: () => Promise.resolve({ audience: saved }),
      } as never,
      {
        parsePlatforms: () => ['twitch'],
        start,
        stopAll: jest.fn(),
      } as never,
      {} as never,
    );
  });

  const publish = (whoCanWatch?: unknown, user = me, audience?: unknown) =>
    controller.publishStream(user, {
      channelName: 'c',
      whoCanWatch: whoCanWatch as never,
      audience,
    });

  it.each([
    VideoVisibility.FREE,
    VideoVisibility.FREE_ADS,
    VideoVisibility.SUBSCRIBERS,
  ])('saves %s with the live', async (visibility) => {
    await publish({ visibility });
    expect(stream).toMatchObject({ status: 'live', visibility });
  });

  it('ends with the saved video, so the app can ask who can watch it', async () => {
    expect(await controller.stopStream(me, { channelName: 'c' })).toEqual({
      ok: true,
      filename: 'a.mp4',
      videoId: 7,
    });
    expect(stream.status).toBe('ended');
  });

  it('saves the rent and buy prices with the live', async () => {
    const chosen = {
      visibility: VideoVisibility.RENT_BUY,
      rentPriceCents: 199,
      buyPriceCents: null,
    };
    await publish(chosen);
    expect(stream).toMatchObject(chosen);
  });

  it.each([
    [LiveAudience.FREE, VideoVisibility.FREE],
    [LiveAudience.FREE_ADS, VideoVisibility.FREE_ADS],
    [LiveAudience.SUBSCRIBERS, VideoVisibility.SUBSCRIBERS],
    [LiveAudience.TICKET, VideoVisibility.PRIVATE],
  ])(
    'goes out to the saved %s audience when no choice is sent',
    async (audience, visibility) => {
      saved = audience;
      await publish();
      expect(stream).toMatchObject({ status: 'live', audience, visibility });
    },
  );

  it('records the audience of a choice sent with the live', async () => {
    saved = LiveAudience.TICKET;
    await publish({ visibility: VideoVisibility.FREE_ADS });
    expect(stream).toMatchObject({
      audience: LiveAudience.FREE_ADS,
      visibility: VideoVisibility.FREE_ADS,
    });
  });

  it('has no audience for a rent or buy live', async () => {
    await publish({
      visibility: VideoVisibility.RENT_BUY,
      rentPriceCents: 199,
    });
    expect(stream.audience).toBeNull();
  });

  it.each([
    [LiveAudience.SUBSCRIBERS, VideoVisibility.SUBSCRIBERS],
    [LiveAudience.TICKET, VideoVisibility.PRIVATE],
    [LiveAudience.PRIVATE, VideoVisibility.PRIVATE],
  ])(
    'goes out to the %s audience chosen for this live',
    async (audience, visibility) => {
      await publish(undefined, me, audience);
      expect(stream).toMatchObject({ status: 'live', audience, visibility });
    },
  );

  it.each([
    ['podcast_1', undefined],
    ['podcast_1', true],
    ['PODCAST_1', true],
    ['host-1', false],
  ])(
    'records %s (isStreaming %s) without going live',
    async (channelName, isStreaming) => {
      await controller.publishStream(me, {
        channelName,
        isStreaming,
        multistream: ['twitch'] as never,
        whoCanWatch: { visibility: VideoVisibility.FREE } as never,
      });
      expect(stream).toMatchObject({
        audience: LiveAudience.PRIVATE,
        visibility: VideoVisibility.PRIVATE,
      });
      expect((start.mock.calls[0] as unknown[])[3]).toEqual([]);
      expect(startRecording).toHaveBeenCalledWith(channelName);
    },
  );

  it('never records or publishes a call', async () => {
    for (const channelName of ['call_1', ' CALL_1']) {
      await expect(
        controller.publishStream(me, { channelName }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        controller.ensureAgoraReady(me, { channelName }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(save).not.toHaveBeenCalled();
    expect(startRecording).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('restreams a live that is not private', async () => {
    await publish(undefined, me, LiveAudience.FREE);
    expect((start.mock.calls[0] as unknown[])[3]).toEqual(['twitch']);
  });

  it('does not restream a private live', async () => {
    await publish(undefined, me, LiveAudience.PRIVATE);
    expect((start.mock.calls[0] as unknown[])[3]).toEqual([]);
  });

  it('does not go live with an unknown audience', async () => {
    await expect(publish(undefined, me, 'rent_buy')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the choice when a later publish leaves it out', async () => {
    await publish({ visibility: VideoVisibility.SUBSCRIBERS });
    await publish();
    expect(stream.visibility).toBe(VideoVisibility.SUBSCRIBERS);
  });

  it.each([
    { visibility: VideoVisibility.PRIVATE },
    { visibility: VideoVisibility.RENT_BUY },
    { visibility: 'ticket' },
    {},
    null,
  ])('does not go live with %j', async (choice) => {
    await expect(publish(choice)).rejects.toBeInstanceOf(BadRequestException);
    expect(stream.status).toBe('created');
    expect(save).not.toHaveBeenCalled();
  });

  it("cannot change someone else's live", async () => {
    await expect(
      publish({ visibility: VideoVisibility.SUBSCRIBERS }, {
        userId: 'auth0|other',
      } as UserDto),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(stream.visibility).toBe(VideoVisibility.FREE);
  });

  it('keeps private lives off the live list', async () => {
    const live = (audience: LiveAudience | null, channelName: string) => ({
      channelName,
      audience,
      user: { auth0UserId: 'auth0|someone' },
    });
    const listing = new StreamController(
      {} as never,
      {} as never,
      {
        findAll: () =>
          Promise.resolve([
            live(LiveAudience.FREE, 'a'),
            live(LiveAudience.PRIVATE, 'b'),
            live(null, 'c'),
          ]),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {
        hiddenFor: () =>
          Promise.resolve({
            blockedUserIds: new Set(),
            reportedChannelNames: new Set(),
          }),
      } as never,
    );
    const shown = await listing.getAgoraStreams(null);
    expect(shown.map((s) => s.channelName)).toEqual(['a', 'c']);
  });
});
