/**
 * Agora cloud recording (mix mode, avFileType ['hls', 'mp4']) writes each recording as
 *
 *   <prefix>/<sid>_<channel>.m3u8           the HLS playlist
 *   <prefix>/<sid>_<channel>_<time>.ts      the HLS segments, one every ~15 s
 *   <prefix>/<sid>_<channel>_<n>.mp4        the mp4 (a new one every 2 hours)
 *
 * The app only ever uses the mp4; the HLS copy can't be turned off (mp4 alone isn't allowed),
 * so it is deleted once the mp4 is safely in S3. `<sid>` is 32 hex characters and unique per
 * recording, so `<prefix>/<sid>_<channel>` (the "stem") names exactly one recording's files.
 */

const SID = '[0-9a-f]{32}';
const MP4 = new RegExp(`^(.*/${SID}_.+)_\\d+\\.mp4$`);
const HLS = new RegExp(`^(.*/${SID}_.+)(?:_\\d+\\.ts|\\.m3u8)$`);

/** The recording an Agora mp4 key belongs to, or null if the key isn't an Agora mp4. */
export function recordingStemOfMp4(key: string): string | null {
  return MP4.exec(key)?.[1] ?? null;
}

/** The recording an Agora HLS file (.m3u8 or .ts) belongs to, or null if it isn't one. */
export function recordingStemOfHls(key: string): string | null {
  return HLS.exec(key)?.[1] ?? null;
}
