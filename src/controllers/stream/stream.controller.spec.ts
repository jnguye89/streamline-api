import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserDto } from 'src/dto/user.dto';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import StreamController from './stream.controller';

describe('StreamController: who can watch', () => {
  const me = { userId: 'auth0|me' } as UserDto;
  let stream: Record<string, unknown>;
  let save: jest.Mock;
  let controller: StreamController;

  beforeEach(() => {
    stream = {
      status: 'created',
      user: { auth0UserId: 'auth0|me', agoraUserId: 1 },
      visibility: VideoVisibility.FREE,
      rentPriceCents: null,
      buyPriceCents: null,
    };
    save = jest.fn(() => Promise.resolve(stream));
    controller = new StreamController(
      {} as never,
      {} as never,
      { findByChannelName: () => Promise.resolve(stream), save } as never,
      {
        getResourceId: jest.fn(),
        startRecording: jest.fn(),
      } as never,
      { assertCanGoLive: jest.fn() } as never,
      {
        parsePlatforms: () => [],
        start: () => Promise.resolve([]),
        stopAll: jest.fn(),
      } as never,
      {} as never,
    );
  });

  const publish = (whoCanWatch?: unknown, user = me) =>
    controller.publishStream(user, {
      channelName: 'c',
      whoCanWatch: whoCanWatch as never,
    });

  it.each([
    VideoVisibility.FREE,
    VideoVisibility.FREE_ADS,
    VideoVisibility.SUBSCRIBERS,
  ])('saves %s with the live', async (visibility) => {
    await publish({ visibility });
    expect(stream).toMatchObject({ status: 'live', visibility });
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
});
