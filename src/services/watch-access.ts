import { isAdmin } from 'src/auth/admin';
import { VideoDto } from 'src/dto/video.dto';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

/**
 * Stripe statuses that still let someone watch: paid up, or a failed renewal Stripe is still
 * retrying (past_due) so one declined card doesn't lock them out at once. A cancelled
 * subscription stays active until its paid month ends.
 */
export const SUBSCRIBED_STATUSES = ['active', 'trialing', 'past_due'] as const;

/**
 * Whether only subscribers may play something of `ownerId`'s and this viewer isn't one: not
 * the owner, not an admin (who may need to judge a report), and not subscribed to them.
 */
export function lockedFor(
  ownerId: string,
  viewerId: string | undefined,
  subscribedTo: ReadonlySet<string>,
): boolean {
  return (
    ownerId !== viewerId && !isAdmin(viewerId) && !subscribedTo.has(ownerId)
  );
}

/** A Subscribers video this viewer can't play yet. */
export function isLockedVideo(
  video: VideoDto,
  viewerId: string | undefined,
  subscribedTo: ReadonlySet<string>,
): boolean {
  return (
    video.visibility === VideoVisibility.SUBSCRIBERS &&
    lockedFor(video.user, viewerId, subscribedTo)
  );
}

/**
 * What a locked video shows: its title, thumbnail and counts, so people see what subscribing
 * gets them, but no links that play it.
 */
export function lockedCopy(video: VideoDto): VideoDto {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { processedPath, ...rest } = video;
  return { ...rest, videoPath: '', locked: true };
}
