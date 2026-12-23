import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import * as fs from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import ffmpeg from 'fluent-ffmpeg';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { VideoRepository } from 'src/repositories/video.repository';
import { VideoStatus } from 'src/entity/video.entity';
import { ElevenLabsService } from 'src/services/third-party/elevenlabs.service';

@Processor('video-processing', {
  lockDuration: 300_000,  // 5 min — covers large file download + transcode
  lockRenewTime: 120_000, // renew lock every 2 min
})
export class VideoProcessingProcessor extends WorkerHost {
  private s3: S3Client;
  private bucket: string;

  /**
   * Keep these values conservative.
   * Strong filters can make user-uploaded videos look unnatural.
   */
  private readonly ffmpegSettings = {
    audio: {
      noiseReduction: true,

      // 1.0 = unchanged
      // 1.2 = 20% louder
      // 0.8 = 20% quieter
      volume: 1.0,

      // Loudness normalization settings
      loudnessTarget: -16,
      truePeak: -1.5,
      loudnessRange: 11,
    },

    video: {
      stabilization: true,

      // brightness range is roughly -1.0 to 1.0
      brightness: 0.03,

      // 1.0 = unchanged
      contrast: 1.08,

      // 1.0 = unchanged
      saturation: 1.10,

      // 1.0 = unchanged
      gamma: 1.0,
    },

    output: {
      crf: 23,
      preset: 'medium',
    },
  };

  constructor(private videoRepository: VideoRepository, private elevenLabsService: ElevenLabsService) {
    super();

    this.bucket = process.env.AWS_S3_BUCKET!;
    this.s3 = new S3Client({
      region: process.env.AWS_REGION,
    });
  }

  async process(job: Job<{ videoId: string, configs: { elevenLabs: boolean } }>) {
    const { videoId, configs } = job.data;

    console.log('Processing video:', videoId);
    if (!videoId) {
      throw new Error('Missing videoId argument');
    }

    if (configs.elevenLabs) {
      await this.processVideoWithElevenLabs(videoId, String(job.id ?? Date.now()));
    } else {
      await this.processVideo(videoId, String(job.id ?? Date.now()));
    }
  }

  /**
   * After any failed try, including a crash that process() never got to see. It's only failed
   * once there are no tries left; until then it's back to waiting.
   */
  @OnWorkerEvent('failed')
  async onFailed(job: Job<{ videoId: string }> | undefined): Promise<void> {
    if (!job?.data.videoId) return;
    try {
      await this.videoRepository.updateProcessingStatus(
        `videos/original/${job.data.videoId}`,
        job.finishedOn ? VideoStatus.FAILED : VideoStatus.QUEUED,
      );
    } catch (err) {
      console.error('Could not save the failure of', job.data.videoId, err);
    }
  }

  private async processVideoWithElevenLabs(videoId: string, jobId: string) {
    const originalKey = `videos/original/${videoId}`;

    const parsedVideo = path.parse(path.basename(videoId));
    const safeBaseName = parsedVideo.name.replace(/[^a-zA-Z0-9-_]/g, '_');

    const processedFileName = `${safeBaseName}.mp4`;
    const processedKey = `videos/processed/${processedFileName}`;

    const tempDir = path.join(process.cwd(), 'tmp');
    fs.mkdirSync(tempDir, { recursive: true });

    const uniquePrefix = `${safeBaseName}-${jobId}-${Date.now()}`;

    const inputPath = path.join(
      tempDir,
      `${uniquePrefix}-input${parsedVideo.ext || '.mp4'}`,
    );

    const extractedAudioPath = path.join(
      tempDir,
      `${uniquePrefix}-extracted-audio.wav`,
    );

    const isolatedAudioPath = path.join(
      tempDir,
      `${uniquePrefix}-isolated-audio.wav`,
    );

    const videoOnlyPath = path.join(
      tempDir,
      `${uniquePrefix}-video-only.mp4`,
    );

    const outputPath = path.join(
      tempDir,
      `${uniquePrefix}-processed.mp4`,
    );

    try {
      await this.videoRepository.updateProcessingStatus(
        originalKey,
        VideoStatus.PROCESSING,
      );

      console.log('Downloading from S3...');
      await this.downloadFromS3(originalKey, inputPath);

      console.log('Extracting audio from video...');
      await this.extractAudioFromVideo(inputPath, extractedAudioPath);

      console.log('Sending audio to ElevenLabs...');
      await this.elevenLabsService.isolateAudio(
        extractedAudioPath,
        isolatedAudioPath,
      );

      console.log('Rendering video without audio...');
      await this.renderVideoOnly(inputPath, videoOnlyPath);

      console.log('Combining cleaned audio with video...');
      await this.muxVideoWithCleanAudio(
        videoOnlyPath,
        isolatedAudioPath,
        outputPath,
      );

      await this.recordDuration(originalKey, outputPath);

      console.log('Uploading processed video...');
      await this.uploadToS3(outputPath, processedKey);

      await this.videoRepository.updateProcessingStatus(
        originalKey,
        VideoStatus.COMPLETED,
        processedKey,
      );

      console.log('Done:', processedKey);
    } catch (err) {
      console.error('ElevenLabs video processing failed:', originalKey, err);

      throw err;
    } finally {
      this.safeDeleteFile(inputPath);
      this.safeDeleteFile(extractedAudioPath);
      this.safeDeleteFile(isolatedAudioPath);
      this.safeDeleteFile(videoOnlyPath);
      this.safeDeleteFile(outputPath);
    }
  }

  private async processVideo(videoId: string, jobId: string) {
    const originalKey = `videos/original/${videoId}`;

    /**
     * Since FFmpeg is always outputting MP4, make sure the processed key is also .mp4.
     * This avoids storing MP4 content under a misleading .mov/.webm/etc. key.
     */
    const parsedVideo = path.parse(path.basename(videoId));
    const safeBaseName = parsedVideo.name.replace(/[^a-zA-Z0-9-_]/g, '_');
    const processedFileName = `${safeBaseName}.mp4`;
    const processedKey = `videos/processed/${processedFileName}`;

    const tempDir = path.join(process.cwd(), 'tmp');
    fs.mkdirSync(tempDir, { recursive: true });

    const uniquePrefix = `${safeBaseName}-${jobId}-${Date.now()}`;
    const inputPath = path.join(tempDir, `${uniquePrefix}-input${parsedVideo.ext || '.mp4'}`);
    const outputPath = path.join(tempDir, `${uniquePrefix}-processed.mp4`);

    try {
      await this.videoRepository.updateProcessingStatus(
        originalKey,
        VideoStatus.PROCESSING,
      );

      console.log('Downloading from S3...');
      await this.downloadFromS3(originalKey, inputPath);

      console.log('Running FFmpeg...');
      await this.runFfmpeg(inputPath, outputPath);

      await this.recordDuration(originalKey, outputPath);

      console.log('Uploading processed video...');
      await this.uploadToS3(outputPath, processedKey);

      await this.videoRepository.updateProcessingStatus(
        originalKey,
        VideoStatus.COMPLETED,
        processedKey,
      );

      console.log('Done:', processedKey);
    } catch (err) {
      console.error('Video processing failed for key:', originalKey, err);

      throw err;
    } finally {
      this.safeDeleteFile(inputPath);
      this.safeDeleteFile(outputPath);
    }
  }

  /** Saves how long the video is, for channels. A video whose length can't be read still publishes. */
  private async recordDuration(videoPath: string, filePath: string) {
    try {
      const seconds = await new Promise<number | undefined>((resolve, reject) =>
        ffmpeg.ffprobe(filePath, (err, data) =>
          err ? reject(err) : resolve(Number(data.format?.duration)),
        ),
      );
      if (seconds && Number.isFinite(seconds) && seconds > 0) {
        await this.videoRepository.setDurationByPath(videoPath, seconds);
      }
    } catch (err) {
      console.warn('Could not read video duration:', videoPath, err);
    }
  }

  private async downloadFromS3(key: string, localPath: string) {
    console.log('Downloading S3 object:', key);

    const result = await this.s3.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );

    if (!result.Body) {
      throw new Error('No S3 body returned');
    }

    await pipeline(
      result.Body as NodeJS.ReadableStream,
      fs.createWriteStream(localPath),
    );
  }

  private async uploadToS3(localPath: string, key: string) {
    const fileStream = fs.createReadStream(localPath);

    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: fileStream,
        ContentType: 'video/mp4',
      }),
    );
  }

  private buildAudioFilters(): string[] {
    const filters: string[] = [];

    if (this.ffmpegSettings.audio.noiseReduction) {
      filters.push('afftdn');
    }

    /**
     * Increase/decrease volume.
     * Keep this before loudnorm so loudnorm can normalize the final loudness after volume adjustment.
     */
    filters.push(`volume=${this.ffmpegSettings.audio.volume}`);

    /**
     * Normalize volume/loudness.
     * I = integrated loudness target
     * TP = true peak limit
     * LRA = loudness range
     */
    filters.push(
      [
        `loudnorm=I=${this.ffmpegSettings.audio.loudnessTarget}`,
        `TP=${this.ffmpegSettings.audio.truePeak}`,
        `LRA=${this.ffmpegSettings.audio.loudnessRange}`,
      ].join(':'),
    );

    return filters;
  }

  private buildVideoFilters(): string[] {
    const filters: string[] = [];

    /**
     * Simple one-pass stabilization.
     * Good enough for mild shake.
     *
     * For stronger stabilization later, replace this with a two-pass
     * vidstabdetect + vidstabtransform implementation.
     */
    if (this.ffmpegSettings.video.stabilization) {
      filters.push('deshake');
    }

    /**
     * Brightness / contrast / color correction.
     *
     * brightness: -1.0 to 1.0
     * contrast: 1.0 is unchanged
     * saturation: 1.0 is unchanged
     * gamma: 1.0 is unchanged
     */
    filters.push(
      [
        `eq=brightness=${this.ffmpegSettings.video.brightness}`,
        `contrast=${this.ffmpegSettings.video.contrast}`,
        `saturation=${this.ffmpegSettings.video.saturation}`,
        `gamma=${this.ffmpegSettings.video.gamma}`,
      ].join(':'),
    );

    return filters;
  }

  private async runFfmpeg(inputPath: string, outputPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      ffmpeg(inputPath)
        .audioFilters(this.buildAudioFilters())
        .videoFilters(this.buildVideoFilters())
        .videoCodec('libx264')
        .audioCodec('aac')
        .format('mp4')
        .outputOptions([
          `-crf ${this.ffmpegSettings.output.crf}`,
          `-preset ${this.ffmpegSettings.output.preset}`,

          // Makes the MP4 start faster in browsers.
          '-movflags +faststart',

          // Better compatibility with browser/video players.
          '-pix_fmt yuv420p',
        ])
        .on('start', (cmd) => {
          console.log('FFmpeg started:', cmd);
        })
        .on('progress', (progress) => {
          if (progress.percent) {
            console.log(`FFmpeg progress: ${progress.percent.toFixed(2)}%`);
          }
        })
        .on('error', (err) => {
          console.error('FFmpeg error:', err);
          reject(err);
        })
        .on('end', () => {
          console.log('FFmpeg completed:', outputPath);
          resolve();
        })
        .save(outputPath);
    });
  }

  private safeDeleteFile(filePath: string) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (err) {
      console.warn('Failed to delete temp file:', filePath, err);
    }
  }

  private async extractAudioFromVideo(
    inputPath: string,
    outputAudioPath: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      ffmpeg(inputPath)
        .noVideo()
        .audioCodec('pcm_s16le')
        .audioFrequency(44100)
        .audioChannels(1)
        .format('wav')
        .on('start', (cmd) => {
          console.log('FFmpeg audio extraction started:', cmd);
        })
        .on('error', (err) => {
          console.error('FFmpeg audio extraction error:', err);
          reject(err);
        })
        .on('end', () => {
          console.log('Audio extracted:', outputAudioPath);
          resolve();
        })
        .save(outputAudioPath);
    });
  }
  private async renderVideoOnly(
    inputPath: string,
    outputVideoPath: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      ffmpeg(inputPath)
        .videoFilters(this.buildVideoFilters())
        .videoCodec('libx264')
        .noAudio()
        .format('mp4')
        .outputOptions([
          `-crf ${this.ffmpegSettings.output.crf}`,
          `-preset ${this.ffmpegSettings.output.preset}`,
          '-movflags +faststart',
          '-pix_fmt yuv420p',
        ])
        .on('start', (cmd) => {
          console.log('FFmpeg video-only render started:', cmd);
        })
        .on('progress', (progress) => {
          if (progress.percent) {
            console.log(
              `Video-only render progress: ${progress.percent.toFixed(2)}%`,
            );
          }
        })
        .on('error', (err) => {
          console.error('FFmpeg video-only render error:', err);
          reject(err);
        })
        .on('end', () => {
          console.log('Video-only render completed:', outputVideoPath);
          resolve();
        })
        .save(outputVideoPath);
    });
  }
  private async muxVideoWithCleanAudio(
    videoOnlyPath: string,
    cleanedAudioPath: string,
    outputPath: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      ffmpeg()
        .input(videoOnlyPath)
        .input(cleanedAudioPath)
        .outputOptions([
          '-map 0:v:0',
          '-map 1:a:0',
          '-shortest',
          '-movflags +faststart',
        ])
        .videoCodec('copy')
        .audioCodec('aac')
        .audioFilters(this.buildPostIsolationAudioFilters())
        .format('mp4')
        .on('start', (cmd) => {
          console.log('FFmpeg mux started:', cmd);
        })
        .on('error', (err) => {
          console.error('FFmpeg mux error:', err);
          reject(err);
        })
        .on('end', () => {
          console.log('Mux completed:', outputPath);
          resolve();
        })
        .save(outputPath);
    });
  }
  private buildPostIsolationAudioFilters(): string[] {
    const filters: string[] = [];

    filters.push(`volume=${this.ffmpegSettings.audio.volume}`);

    filters.push(
      [
        `loudnorm=I=${this.ffmpegSettings.audio.loudnessTarget}`,
        `TP=${this.ffmpegSettings.audio.truePeak}`,
        `LRA=${this.ffmpegSettings.audio.loudnessRange}`,
      ].join(':'),
    );

    return filters;
  }
}