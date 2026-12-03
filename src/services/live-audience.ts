import { BadRequestException } from '@nestjs/common';
import { LiveAudience } from 'src/enums/live-audience.enum';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

export function isLiveAudience(value: unknown): value is LiveAudience {
  return Object.values(LiveAudience).includes(value as LiveAudience);
}

/**
 * Checks an audience sent by an app. Private is only for one live as it starts (`forOneLive`),
 * not the account's choice or a planned live.
 */
export function parseLiveAudience(
  value: unknown,
  { forOneLive = false } = {},
): LiveAudience {
  const allowed = Object.values(LiveAudience).filter(
    (a) => forOneLive || a !== LiveAudience.PRIVATE,
  );
  if (!allowed.includes(value as LiveAudience)) {
    throw new BadRequestException(
      `audience must be one of ${allowed.join(', ')}`,
    );
  }
  return value as LiveAudience;
}

/**
 * Who can watch a live's recording once it ends. A ticket only got someone into the live, so
 * its recording is Private and its owner decides what happens to it next.
 */
export function recordingVisibility(audience: LiveAudience): VideoVisibility {
  switch (audience) {
    case LiveAudience.FREE:
      return VideoVisibility.FREE;
    case LiveAudience.FREE_ADS:
      return VideoVisibility.FREE_ADS;
    case LiveAudience.SUBSCRIBERS:
      return VideoVisibility.SUBSCRIBERS;
    case LiveAudience.TICKET:
    case LiveAudience.PRIVATE:
      return VideoVisibility.PRIVATE;
  }
}

/** The audience a live chosen as a video type has, when there is one (rent or buy has none). */
export function audienceOf(visibility: VideoVisibility): LiveAudience | null {
  return isLiveAudience(visibility) ? visibility : null;
}
