/**
 * Agora cloud recording (mix mode, avFileType ['hls', 'mp4']) writes each recording as
 *
 *   <prefix>/<sid>_<channel>.m3u8           the HLS playlist
 *   <prefix>/<sid>_<channel>_<time>.ts      the HLS segments, one every ~15 s
 *   <prefix>/<sid>_<channel>_<n>.mp4        the mp4 (a new one every ~3 hours or 2 GB)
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

/** Where recordings are written (fileNamePrefix when one starts). */
export const RECORDINGS_PREFIX = 'videos/original';

/** How long to leave a listing alone before trusting that no more parts are coming. */
const SETTLE_MS = 60 * 1000;
/** After this long, a file written before the recording was ended counts as the last one. */
const LATE_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 1000;

const partOf = (key: string) => Number(/_(\d+)\.mp4$/.exec(key)?.[1] ?? NaN);

/**
 * A recording's mp4s in order, or null if some may still be on their way.
 *
 * `reported` is what Agora said it uploaded, when it said so. Without that it takes a gapless
 * run of parts that has stopped growing, the last of them written after the recording ended:
 * a long recording's earlier parts are there hours before its last one. A recording that
 * stopped by itself, before it was ended, has no such file, so that is only waited for a while.
 */
export function finishedParts(
  objects: { key: string; modified?: Date }[],
  endedAt: Date,
  reported: string[] = [],
  now = Date.now(),
): string[] | null {
  const parts = objects
    .filter(({ key }) => !isNaN(partOf(key)))
    .sort((a, b) => partOf(a.key) - partOf(b.key));
  const keys = parts.map(({ key }) => key);
  if (!keys.length) return null;
  if (reported.length) {
    return reported.every((key) => keys.includes(key)) ? keys : null;
  }
  if (!keys.every((key, i) => partOf(key) === i)) return null;
  const newest = Math.max(...parts.map((p) => p.modified?.getTime() ?? 0));
  if (now - newest < SETTLE_MS) return null;
  const ended = endedAt.getTime();
  return newest >= ended - CLOCK_SKEW_MS || now - ended >= LATE_MS
    ? keys
    : null;
}
