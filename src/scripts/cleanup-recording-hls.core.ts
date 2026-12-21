import {
  recordingStemOfHls,
  recordingStemOfMp4,
} from 'src/services/third-party/agora/recording-files';

export interface HlsCleanupPlan {
  /** HLS files of recordings whose mp4 is in the bucket: safe to delete. */
  withMp4: string[];
  /** Recordings with HLS files but no mp4 (the HLS is their only copy), by stem. */
  withoutMp4: Map<string, string[]>;
}

/** Sorts a bucket listing's Agora HLS files by whether their recording has an mp4. */
export function planHlsCleanup(keys: string[]): HlsCleanupPlan {
  const mp4Stems = new Set(
    keys.map(recordingStemOfMp4).filter((s): s is string => s !== null),
  );
  const plan: HlsCleanupPlan = { withMp4: [], withoutMp4: new Map() };
  for (const key of keys) {
    const stem = recordingStemOfHls(key);
    if (!stem) continue;
    if (mp4Stems.has(stem)) {
      plan.withMp4.push(key);
    } else {
      plan.withoutMp4.set(stem, [...(plan.withoutMp4.get(stem) ?? []), key]);
    }
  }
  return plan;
}

export interface CleanupOptions {
  prefix: string;
  delete: boolean;
  includeWithoutMp4: boolean;
}

export function parseArgs(argv: string[]): CleanupOptions {
  const options: CleanupOptions = {
    prefix: 'videos/original/',
    delete: false,
    includeWithoutMp4: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--delete') options.delete = true;
    else if (arg === '--include-without-mp4') options.includeWithoutMp4 = true;
    else if (arg === '--prefix' && argv[i + 1]) options.prefix = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}
