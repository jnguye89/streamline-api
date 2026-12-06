import { Injectable } from '@nestjs/common';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  S3Client,
  ListObjectsV2Command,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3';
import { v4 as uuidv4 } from 'uuid';
import mime from 'mime-types'; // not 'mime'
import { Readable } from 'stream';
import { Upload } from '@aws-sdk/lib-storage';
import { LogService } from '../log.service';

@Injectable()
export class S3Service {
  private s3: S3Client;
  private readonly bucket = process.env.AWS_S3_BUCKET;

  constructor(private logService: LogService) {
    this.s3 = new S3Client({ region: process.env.AWS_REGION });
  }

  async uploadAudioToS3(file: Express.Multer.File): Promise<string> {
    const extension = mime.extension(file.mimetype);
    if (!extension) {
      await this.logService.insertLog(
        'Invalid mimetype',
        's3Service,uploadAudioToS3',
      );
      throw new Error('Invalid mimetype');
    }

    const key = `audio/${uuidv4()}.${extension}`;

    const uploadParams = {
      Bucket: this.bucket,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype,
    };

    await this.s3.send(new PutObjectCommand(uploadParams));

    return `https://${this.bucket}.s3.${process.env.AWS_REGION}.amazonaws.com/${key}`;
  }

  /**
   * Stores a profile picture and returns its permanent public URL. Public, like uploaded
   * audio, because the URL is saved as the user's Auth0 `picture` and has to keep working —
   * a signed URL would expire. Each upload gets a fresh key, so clients never see a stale
   * cached image.
   */
  async uploadProfilePicture(file: Express.Multer.File): Promise<string> {
    return this.uploadPublic(file, 'avatars');
  }

  /**
   * Stores a file under `prefix/` with a fresh key and returns its permanent public URL: for
   * things whose URL is saved and shown as is (profile pictures, poster pictures).
   *
   * Public through the bucket policy, which lets anyone read `avatars/*`, `posters/*` and
   * `audio/*`. No per-file ACL: the server's role isn't allowed to set one, and buckets with
   * ACLs turned off reject them.
   */
  async uploadPublic(
    file: Express.Multer.File,
    prefix: string,
  ): Promise<string> {
    const extension = mime.extension(file.mimetype);
    if (!extension) {
      throw new Error(`No file extension for ${file.mimetype}`);
    }

    const key = `${prefix}/${uuidv4()}.${extension}`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );

    return `https://${this.bucket}.s3.${process.env.AWS_REGION}.amazonaws.com/${key}`;
  }

  /**
   * The bucket key for something stored either as a bare key (videos) or as this bucket's
   * public URL (audio, profile pictures). Null for anything that isn't in this bucket, such
   * as Auth0's default avatars.
   */
  keyFor(pathOrUrl: string | null | undefined): string | null {
    const value = pathOrUrl?.trim();
    if (!value) return null;
    if (!/^https?:\/\//i.test(value)) return value.replace(/^\/+/, '') || null;
    try {
      const url = new URL(value);
      if (
        url.hostname !==
        `${this.bucket}.s3.${process.env.AWS_REGION}.amazonaws.com`
      ) {
        return null;
      }
      return decodeURIComponent(url.pathname.replace(/^\/+/, '')) || null;
    } catch {
      return null;
    }
  }

  /** Deletes the given keys, 1,000 per request (S3's limit). Missing keys aren't an error. */
  async deleteObjects(keys: string[]): Promise<void> {
    const unique = [...new Set(keys)];
    for (let i = 0; i < unique.length; i += 1000) {
      const batch = unique.slice(i, i + 1000);
      const { Errors } = await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      if (Errors?.length) {
        throw new Error(
          `S3 couldn't delete ${Errors.length} object(s), e.g. ${Errors[0].Key}: ${Errors[0].Code} ${Errors[0].Message}`,
        );
      }
    }
  }

  async listFiles(prefix = 'uploads'): Promise<string[]> {
    try {
      const command = new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
      });

      const response = await this.s3.send(command);
      const files = response.Contents?.filter(
        (item) => item.Key !== `${prefix}/`,
      );

      if (!files) return [];
      const signedUrls = await Promise.all(
        files.map((item) => {
          const getCmd = new GetObjectCommand({
            Bucket: this.bucket,
            Key: item.Key!,
          });
          return getSignedUrl(this.s3, getCmd, { expiresIn: 3600 }); // 1 hour
        }),
      );
      return signedUrls;
    } catch (error: unknown) {
      console.error('Error listing files from S3:', error);
      await this.logService.insertLog(String(error), 's3Service.listFiles');
      throw error;
    }
  }

  async getSignedUrl(key: string): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    return getSignedUrl(this.s3, command, { expiresIn: 3600 }); // 1 hour
  }

  async streamUrlToS3(
    url: string,
    video_id: string,
    extension: string,
  ): Promise<string> {
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      await this.logService.insertLog(
        `Download failed: ${res.status}`,
        's3Service.streamUrlToS3',
      );
      throw new Error(`Download failed: ${res.status}`);
    }

    // Convert WHATWG ReadableStream -> Node Readable for AWS SDK
    const bodyStream = Readable.fromWeb(
      res.body as unknown as import('node:stream/web').ReadableStream,
    );

    // const datePrefix = new Date().toISOString().slice(0, 10);
    const key = `uploads/wowza/${video_id}.${extension}`;

    const uploader = new Upload({
      client: this.s3,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: bodyStream,
        ContentType: 'video/mp4',
      },
      queueSize: 4, // parallel parts
      partSize: 8 * 1024 * 1024, // 8 MB parts
      leavePartsOnError: false,
    });

    await uploader.done();
    return key;
  }

  public async generateUploadUrl(
    fileName: string,
    mimeType: string,
    keyRoot: string,
  ): Promise<{ uploadUrl: string; key: string }> {
    const key = `${keyRoot}/${uuidv4()}-${fileName}`;
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mimeType,
      // ACL: 'public-read', // optional
    });

    const uploadUrl = await getSignedUrl(this.s3, command, { expiresIn: 600 }); // 10 min

    return { uploadUrl, key };
  }
}
