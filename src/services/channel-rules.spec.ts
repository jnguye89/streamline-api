import { BadRequestException } from '@nestjs/common';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import {
  channelBlocker,
  checkUpdateShape,
  DEFAULT_LOOP_MIN_SECONDS,
  loopMinSeconds,
  playableVideos,
  reportedDurations,
  totalSeconds,
} from './channel-rules';

const owner = 'auth0|owner';
const video = (
  id: number,
  visibility: VideoVisibility,
  durationSeconds: number | null = 60,
  user = owner,
) => ({ id, user, visibility, durationSeconds });

describe('channel rules', () => {
  it.each([VideoVisibility.PRIVATE, VideoVisibility.RENT_BUY])(
    'never takes %s videos',
    (visibility) => {
      for (const subscribersOnly of [false, true]) {
        expect(
          channelBlocker(video(1, visibility), owner, subscribersOnly),
        ).not.toBeNull();
      }
    },
  );

  it('takes subscriber videos only on a subscribers-only channel', () => {
    const v = video(1, VideoVisibility.SUBSCRIBERS);
    expect(channelBlocker(v, owner, false)).not.toBeNull();
    expect(channelBlocker(v, owner, true)).toBeNull();
  });

  it.each([VideoVisibility.FREE, VideoVisibility.FREE_ADS])(
    'takes %s videos',
    (visibility) => {
      expect(channelBlocker(video(1, visibility), owner, false)).toBeNull();
    },
  );

  it('never takes someone else’s video', () => {
    expect(
      channelBlocker(
        video(1, VideoVisibility.FREE, 60, 'auth0|x'),
        owner,
        true,
      ),
    ).not.toBeNull();
  });

  it('plays what may be on it, in order, and adds up known lengths', () => {
    const videos = [
      video(3, VideoVisibility.FREE, 100),
      video(1, VideoVisibility.PRIVATE, 1000),
      video(2, VideoVisibility.SUBSCRIBERS, 50),
      video(4, VideoVisibility.FREE_ADS, null),
    ];
    const playable = playableVideos(videos, owner, false);
    expect(playable.map((v) => v.id)).toEqual([3, 4]);
    expect(totalSeconds(playable)).toBe(100);
  });

  it('loops from 6 h unless configured otherwise', () => {
    expect(loopMinSeconds(undefined)).toBe(DEFAULT_LOOP_MIN_SECONDS);
    expect(DEFAULT_LOOP_MIN_SECONDS).toBe(21600);
    expect(loopMinSeconds('3600')).toBe(3600);
    expect(loopMinSeconds('nonsense')).toBe(DEFAULT_LOOP_MIN_SECONDS);
    expect(loopMinSeconds('0')).toBe(DEFAULT_LOOP_MIN_SECONDS);
  });

  it.each([
    { enabled: 'yes' },
    { videoIds: [1, 1] },
    { videoIds: [1.5] },
    { videoIds: 'all' },
  ])('refuses the update %p', (update) => {
    expect(() => checkUpdateShape(update as never)).toThrow(
      BadRequestException,
    );
  });

  it('keeps only believable reported lengths', () => {
    expect([
      ...reportedDurations({
        '1': 90,
        '2': -1,
        x: 5,
        '3': Infinity,
        '4': 1e9,
      } as never),
    ]).toEqual([[1, 90]]);
  });
});
