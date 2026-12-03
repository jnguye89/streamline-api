import { BadRequestException } from '@nestjs/common';
import { LiveAudience } from 'src/enums/live-audience.enum';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import {
  audienceOf,
  parseLiveAudience,
  recordingVisibility,
} from './live-audience';

describe('live audience', () => {
  it.each(['free', 'free_ads', 'subscribers', 'ticket'])(
    'accepts %s',
    (audience) => {
      expect(parseLiveAudience(audience)).toBe(audience);
    },
  );

  it('accepts private only for one live', () => {
    expect(() => parseLiveAudience('private')).toThrow(BadRequestException);
    expect(parseLiveAudience('private', { forOneLive: true })).toBe(
      LiveAudience.PRIVATE,
    );
  });

  it.each(['rent_buy', 'Free', '', null, undefined, 3])(
    'refuses %j',
    (value) => {
      expect(() => parseLiveAudience(value)).toThrow(BadRequestException);
    },
  );

  it('saves a ticketed live as private', () => {
    expect(recordingVisibility(LiveAudience.TICKET)).toBe(
      VideoVisibility.PRIVATE,
    );
    expect(recordingVisibility(LiveAudience.PRIVATE)).toBe(
      VideoVisibility.PRIVATE,
    );
    expect(recordingVisibility(LiveAudience.SUBSCRIBERS)).toBe(
      VideoVisibility.SUBSCRIBERS,
    );
  });

  it('finds the audience of a video type', () => {
    expect(audienceOf(VideoVisibility.FREE_ADS)).toBe(LiveAudience.FREE_ADS);
    expect(audienceOf(VideoVisibility.RENT_BUY)).toBeNull();
  });
});
