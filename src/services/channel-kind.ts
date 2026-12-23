import { ForbiddenException } from '@nestjs/common';

/**
 * What an Agora channel is for, from the name the apps give it: call_…, podcast_…, or
 * anything else for a live (host-…).
 */
function hasPrefix(channelName: string, prefix: string): boolean {
  // MySQL finds channel names whatever their case, so match them the same way here.
  return `${channelName}`.trim().toLowerCase().startsWith(prefix);
}

/** A private call: never recorded, published, restreamed or open to viewers. */
export function isCallChannel(channelName: string): boolean {
  return hasPrefix(channelName, 'call_');
}

/** A podcast: recorded and saved as Private, but never live. */
export function isPodcastChannel(channelName: string): boolean {
  return hasPrefix(channelName, 'podcast_');
}

export function assertNotCall(channelName: string): void {
  if (isCallChannel(channelName)) {
    throw new ForbiddenException(
      'Calls are private: they are never recorded or live',
    );
  }
}
