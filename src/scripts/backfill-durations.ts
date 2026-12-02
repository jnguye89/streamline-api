/**
 * Saves the length of every video that doesn't have one yet — videos uploaded before lengths
 * were recorded, or never processed. ffprobe reads each from a signed S3 link (only as much of
 * the file as it needs). Safe to run again: it only ever fills in missing lengths.
 *
 *   npm run backfill:durations -- [--dry-run] [--limit 100] [--concurrency 4]
 *
 * Uses the same RDS_*, STREAMLINE_DB_NAME, AWS_REGION and AWS_S3_BUCKET settings as the API.
 */
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import ffmpeg from 'fluent-ffmpeg';
import { Video } from 'src/entity/video.entity';
import { VideoRepository } from 'src/repositories/video.repository';
import { backfillDurations, parseArgs } from './backfill-durations.core';

@Module({
  imports: [
    ConfigModule.forRoot({ cache: true, isGlobal: true }),
    TypeOrmModule.forRoot({
      type: 'mysql',
      host: process.env.RDS_HOSTNAME,
      port: parseInt(process.env.RDS_PORT ?? '3306', 10),
      username: process.env.RDS_USERNAME,
      password: process.env.RDS_PASSWORD,
      database: process.env.STREAMLINE_DB_NAME,
      autoLoadEntities: true,
      // The API owns the schema; this only reads and updates rows.
      synchronize: false,
      timezone: 'Z',
    }),
    TypeOrmModule.forFeature([Video]),
  ],
  providers: [VideoRepository],
})
class BackfillModule {}

const PROBE_TIMEOUT_MS = 60_000;

function probe(url: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('ffprobe timed out')),
      PROBE_TIMEOUT_MS,
    );
    ffmpeg.ffprobe(url, (err, data) => {
      clearTimeout(timer);
      if (err)
        return reject(err instanceof Error ? err : new Error(String(err)));
      const seconds = Number(data.format?.duration);
      resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : null);
    });
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const app = await NestFactory.createApplicationContext(BackfillModule, {
    logger: ['error', 'warn'],
  });
  const videos = app.get(VideoRepository);
  const s3 = new S3Client({ region: process.env.AWS_REGION });
  const bucket = process.env.AWS_S3_BUCKET;

  try {
    const result = await backfillDurations({
      ...options,
      findMissing: (limit) => videos.findMissingDurations(limit),
      sign: (key) =>
        getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), {
          expiresIn: 3600,
        }),
      probe,
      save: (id, seconds) => videos.setMissingDuration(id, seconds),
      log: (line) => console.log(line),
    });
    console.log(
      `${options.dryRun ? 'Dry run: would save' : 'Saved'} ${result.saved} of ${result.checked}; ` +
        `${result.failed.length} couldn’t be read` +
        (result.failed.length ? ` (ids ${result.failed.join(', ')})` : ''),
    );
    process.exitCode = result.failed.length ? 1 : 0;
  } finally {
    await app.close();
  }
}

void main().catch((e) => {
  console.error('Backfill failed:', e);
  process.exit(1);
});
