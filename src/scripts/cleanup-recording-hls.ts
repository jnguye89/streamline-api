/**
 * Deletes the HLS copies (.m3u8 playlists and .ts segments) Agora cloud recording left in the
 * bucket. Nothing in the app reads them: it plays and processes the mp4. New recordings clean
 * up after themselves (AgoraRecordingService.stopRecording); this clears the ones from before.
 *
 *   npm run cleanup:recording-hls                          lists what it would delete
 *   npm run cleanup:recording-hls -- --delete              deletes it
 *   npm run cleanup:recording-hls -- --delete --include-without-mp4
 *
 * By default it only deletes HLS files of recordings whose mp4 is in the bucket. Recordings
 * with no mp4 are listed, not deleted: their HLS files are their only copy. They have no
 * video in the app (stopping a recording without an mp4 saves none), so delete them with
 * --include-without-mp4 once you've checked you don't want them.
 *
 * Options: --prefix <prefix> (default videos/original/). Uses AWS_REGION and AWS_S3_BUCKET,
 * from the environment or .env.
 */
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  _Object,
} from '@aws-sdk/client-s3';
import { existsSync } from 'fs';
import { parseArgs, planHlsCleanup } from './cleanup-recording-hls.core';

function mb(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function main() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const options = parseArgs(process.argv.slice(2));
  const bucket = process.env.AWS_S3_BUCKET;
  if (!bucket) throw new Error('AWS_S3_BUCKET is not set');
  const s3 = new S3Client({ region: process.env.AWS_REGION });

  const objects: _Object[] = [];
  let ContinuationToken: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: options.prefix,
        ContinuationToken,
      }),
    );
    objects.push(...(page.Contents ?? []));
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);

  const size = new Map(objects.map((o) => [o.Key!, o.Size ?? 0]));
  const total = (keys: string[]) => keys.reduce((n, k) => n + (size.get(k) ?? 0), 0);
  const plan = planHlsCleanup(objects.map((o) => o.Key!));

  console.log(`Bucket ${bucket}, prefix ${options.prefix}: ${objects.length} objects`);
  console.log(
    `HLS files of recordings that have an mp4: ${plan.withMp4.length} (${mb(total(plan.withMp4))})`,
  );
  console.log(`Recordings with HLS files but no mp4: ${plan.withoutMp4.size}`);
  for (const [stem, keys] of plan.withoutMp4) {
    console.log(`  ${stem}  ${keys.length} files, ${mb(total(keys))}`);
  }

  const toDelete = [
    ...plan.withMp4,
    ...(options.includeWithoutMp4 ? [...plan.withoutMp4.values()].flat() : []),
  ];
  if (!options.delete) {
    console.log(
      `\nDry run: would delete ${toDelete.length} files (${mb(total(toDelete))}). ` +
        'Run again with --delete to delete them' +
        (options.includeWithoutMp4 ? '.' : ', and --include-without-mp4 for the recordings with no mp4.'),
    );
    return;
  }

  for (let i = 0; i < toDelete.length; i += 1000) {
    const batch = toDelete.slice(i, i + 1000);
    const { Errors } = await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    if (Errors?.length) {
      throw new Error(
        `Couldn't delete ${Errors.length} file(s), e.g. ${Errors[0].Key}: ${Errors[0].Code} ${Errors[0].Message}`,
      );
    }
    console.log(`Deleted ${Math.min(i + 1000, toDelete.length)} of ${toDelete.length}`);
  }
  console.log(`Done: deleted ${toDelete.length} files (${mb(total(toDelete))}).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
