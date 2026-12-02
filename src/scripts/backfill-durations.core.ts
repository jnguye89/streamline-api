/** The backfill itself, apart from the database, S3 and ffprobe, so it can be tested. */

export type BackfillOptions = {
  /** Read and report, but save nothing. */
  dryRun: boolean;
  /** At most this many videos; all of them when undefined. */
  limit?: number;
  /** How many to read at once. */
  concurrency: number;
};

type MissingVideo = {
  id: number;
  videoPath: string;
  processedPath?: string | null;
};

export type BackfillDeps = BackfillOptions & {
  findMissing: (limit?: number) => Promise<MissingVideo[]>;
  /** A link ffprobe can read the stored file from. */
  sign: (key: string) => Promise<string>;
  /** Seconds, or null when the file has no length to read. */
  probe: (url: string) => Promise<number | null>;
  save: (id: number, seconds: number) => Promise<void>;
  log: (line: string) => void;
};

export type BackfillResult = {
  checked: number;
  saved: number;
  /** Ids whose length couldn't be read; they stay empty. */
  failed: number[];
};

const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 16;

function positiveInt(flag: string, value: string | undefined): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${flag} needs a whole number above 0`);
  }
  return n;
}

export function parseArgs(args: string[]): BackfillOptions {
  const options: BackfillOptions = {
    dryRun: false,
    concurrency: DEFAULT_CONCURRENCY,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--limit') options.limit = positiveInt(arg, args[++i]);
    else if (arg === '--concurrency') {
      options.concurrency = Math.min(
        positiveInt(arg, args[++i]),
        MAX_CONCURRENCY,
      );
    } else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

export async function backfillDurations(
  deps: BackfillDeps,
): Promise<BackfillResult> {
  const videos = await deps.findMissing(deps.limit);
  deps.log(`${videos.length} videos have no length saved.`);
  const result: BackfillResult = { checked: 0, saved: 0, failed: [] };

  let next = 0;
  const work = async () => {
    while (next < videos.length) {
      const video = videos[next++];
      result.checked++;
      try {
        // The processed file is what plays, so its length is the one that counts.
        const url = await deps.sign(video.processedPath || video.videoPath);
        const seconds = await deps.probe(url);
        if (seconds === null) throw new Error('no duration in file');
        if (!deps.dryRun) await deps.save(video.id, seconds);
        result.saved++;
        deps.log(`#${video.id}: ${seconds.toFixed(1)} s`);
      } catch (e) {
        result.failed.push(video.id);
        deps.log(
          `#${video.id}: couldn’t read (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`,
        );
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(deps.concurrency, videos.length) }, work),
  );
  result.failed.sort((a, b) => a - b);
  return result;
}
