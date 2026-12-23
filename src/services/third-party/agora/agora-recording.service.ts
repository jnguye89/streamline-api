import { Injectable, NotFoundException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { AgoraTokenService } from './agora-token.service';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { PodcastRepository } from 'src/repositories/podcast.repository';
import { Podcast } from 'src/entity/podcast.entity';
import { AgoraStopResponseDto } from 'src/dto/agora-stop-response.dto';
import { VideoRepository } from 'src/repositories/video.repository';
import { Video } from 'src/entity/video.entity';
import { AgoraStreamRepository } from 'src/repositories/agora-stream.repository';
import { assertNotCall } from 'src/services/channel-kind';
import { VideoQueueService } from 'src/services/video-queue.service';
import { S3Service } from 'src/services/third-party/s3.service';
import { finishedParts, RECORDINGS_PREFIX } from './recording-files';

/** Agora answers once its upload is done, or gives up on that after 20 seconds. */
const STOP_TIMEOUT_MS = 30 * 1000;
const CHECK_INTERVAL_MS = 60 * 1000;
/** Agora keeps a file it couldn't upload for 48 hours, trying again. */
const GIVE_UP_MS = 49 * 60 * 60 * 1000;
/** Agora's code for a recording in which nobody sent anything. */
const NOTHING_RECORDED = 435;

/** Owner of a video that was still saving when its owner's account was deleted. */
export const DELETED_OWNER = '';

type SavingVideo = Pick<Video, 'id'> & {
  recordingSid: string;
  savingSince: Date;
};

@Injectable()
export class AgoraRecordingService {
  private baseUrl = 'https://api.agora.io/v1/apps';
  private finishing = false;

  constructor(
    private agoraTokenService: AgoraTokenService,
    private http: HttpService,
    private podcastRepository: PodcastRepository,
    private videoRepository: VideoRepository,
    private videoQueueService: VideoQueueService,
    private agoraStreamRepository: AgoraStreamRepository,
    private s3Service: S3Service,
  ) {}

  async getResourceId(channelName: string, userId: string) {
    assertNotCall(channelName);
    // const uid = `${channelName}_${crypto.randomUUID()}`;
    //console.log('channel name: ', channelName)
    const uid = Math.floor(Math.random() * 100000000);
    const url = `${this.baseUrl}/${process.env.AGORA_APP_ID}/cloud_recording/acquire`;
    const payload = {
      cname: channelName,
      uid: `${uid}`,
      clientRequest: {},
    };
    //console.log('getting resourceId', payload);

    //console.log('agora token: ', this.agoraTokenService.createBasicAuthToken());
    const { data } = await firstValueFrom(
      this.http.post<{ resourceId: string }>(url, payload, {
        headers: {
          Authorization: `Basic ${this.agoraTokenService.createBasicAuthToken()}`,
        },
      }),
    );

    //console.log('resourceId: ', data.resourceId);
    // TODO: Add podcast status
    const dto = {
      resourceId: data.resourceId,
      recordingUid: uid,
      auth0UserId: userId,
      channelName,
    } as Podcast;
    //console.log('podcast dto: ', dto);
    await this.podcastRepository.addPodcast(dto);

    return data.resourceId;
  }

  async startRecording(channelName: string) {
    assertNotCall(channelName);
    const podcast = await this.podcastRepository.getPodcast(channelName);
    const url = `${this.baseUrl}/${process.env.AGORA_APP_ID}/cloud_recording/resourceid/${encodeURIComponent(podcast.resourceId)}/mode/mix/start`;
    const token = await this.agoraTokenService.createTokens(
      podcast.recordingUid,
      podcast.channelName,
    );
    const payload = {
      cname: channelName,
      uid: String(podcast.recordingUid), // recorder UID
      clientRequest: {
        token: token.rtcToken,

        storageConfig: {
          vendor: 1, // 1 = AWS S3
          region: Number(process.env.AGORA_S3_REGION ?? 2),
          bucket: process.env.AWS_S3_BUCKET,
          accessKey: process.env.AGORA_S3_ACCESS_KEY,
          secretKey: process.env.AGORA_S3_SECRET,
          fileNamePrefix: RECORDINGS_PREFIX.split('/'),
        },

        // ✅ make sure we subscribe to ALL audio/video streams
        recordingConfig: {
          channelType: 0,
          maxIdleTime: 120,
          subscribeAudioUids: ['#allstream#'],
          subscribeVideoUids: ['#allstream#'],
          transcodingConfig: {
            width: 1280,
            height: 720,
            fps: 15,
            bitrate: 1200,
            mixedVideoLayout: 1,
          },
        },
        recordingFileConfig: {
          avFileType: ['hls', 'mp4'], // mp4-only is not allowed
        },
      },
    };

    //console.log('starting recording payload :', payload);

    const { data } = await firstValueFrom(
      this.http.post<{ sid: string }>(url, payload, {
        headers: {
          Authorization: `Basic ${this.agoraTokenService.createBasicAuthToken()}`,
        },
      }),
    );

    //console.log('start recording response ', data);

    const queryUrl = `${this.baseUrl}/${process.env.AGORA_APP_ID}/cloud_recording/resourceid/${encodeURIComponent(podcast.resourceId)}/sid/${encodeURIComponent(data.sid)}/mode/mix/query`;
    //console.log('query Url: ', queryUrl);
    await firstValueFrom(
      this.http.get(queryUrl, {
        headers: {
          Authorization: `Basic ${this.agoraTokenService.createBasicAuthToken()}`,
        },
      }),
    );

    // TODO: Add podcast status
    const dto = {
      sid: data.sid,
      channelName,
    } as Podcast;
    //console.log('poadcast entity update: ', dto);
    await this.podcastRepository.updatePodcast(dto);

    return data.sid;
  }

  /**
   * Ends the recording and saves it as a video at once, for whoever the live was set to. Its
   * file can take a while to arrive, so that part goes on in the background: the video is
   * "still saving" (savingSince) until finishRecording has found the file.
   *
   * `filename` stands for the recording in processVideo; it isn't a stored file's name.
   */
  async stopRecording(
    channelName: string,
  ): Promise<{ filename?: string; videoId?: number }> {
    const podcast = await this.podcastRepository.getPodcast(channelName);
    const { sid } = podcast;
    if (!sid) throw new Error(`${channelName} was never recorded`);

    // Ended twice: it's saved already.
    const [existing] = await this.videoRepository.findByRecording(sid);
    if (existing) return { filename: sid, videoId: existing.id };

    const stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    const savingSince = new Date();
    const { id: videoId } = await this.videoRepository.create({
      user: podcast.auth0UserId,
      videoPath: `${RECORDINGS_PREFIX}/${sid}`,
      recordingSid: sid,
      savingSince,
      ...(stream && {
        visibility: stream.visibility,
        rentPriceCents: stream.rentPriceCents,
        buyPriceCents: stream.buyPriceCents,
      }),
    });

    void this.stopAndFinish(podcast, {
      id: videoId as number,
      recordingSid: sid,
      savingSince,
    });
    return { filename: sid, videoId };
  }

  /** Never throws: whatever goes wrong here, finishRecordings tries again. */
  private async stopAndFinish(
    podcast: Podcast,
    video: SavingVideo,
  ): Promise<void> {
    try {
      const { code, serverResponse } = await this.stopAtAgora(podcast);
      if (code === NOTHING_RECORDED) {
        console.warn(`Nothing was recorded on ${podcast.channelName}`);
        await this.videoRepository.giveUpSaving(video.id);
        return;
      }
      const files = serverResponse?.fileList;
      const uploaded = Array.isArray(files)
        ? files.map((f) => f.fileName).filter((f) => f.endsWith('.mp4'))
        : [];
      if (uploaded.length) await this.finishRecording(video, uploaded);
    } catch (err) {
      console.error(
        `Recording ${video.recordingSid} isn't saved yet, will keep checking:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async stopAtAgora(podcast: Podcast): Promise<AgoraStopResponseDto> {
    const url = `${this.baseUrl}/${process.env.AGORA_APP_ID}/cloud_recording/resourceid/${encodeURIComponent(podcast.resourceId)}/sid/${podcast.sid}/mode/mix/stop`;
    const { data } = await firstValueFrom(
      this.http.post<AgoraStopResponseDto>(
        url,
        {
          cname: podcast.channelName,
          uid: `${podcast.recordingUid}`,
          clientRequest: {},
        },
        {
          headers: {
            Authorization: `Basic ${this.agoraTokenService.createBasicAuthToken()}`,
          },
          timeout: STOP_TIMEOUT_MS,
        },
      ),
    );
    return data;
  }

  /** Looks for the files of recordings that are still saving. Survives restarts. */
  @Interval(CHECK_INTERVAL_MS)
  async finishRecordings(): Promise<void> {
    if (this.finishing) return;
    this.finishing = true;
    try {
      // Newer ones are still with stopAndFinish.
      const before = new Date(Date.now() - CHECK_INTERVAL_MS);
      for (const video of await this.videoRepository.findStillSaving(before)) {
        await this.finishRecording(video as SavingVideo).catch((err) =>
          console.error(`Could not check ${video.recordingSid}:`, err),
        );
      }
    } catch (err) {
      console.error('Could not look for recordings still saving:', err);
    } finally {
      this.finishing = false;
    }
  }

  private async finishRecording(
    video: SavingVideo,
    uploaded?: string[],
  ): Promise<void> {
    const sid = video.recordingSid;
    const objects = await this.s3Service.listObjects(
      `${RECORDINGS_PREFIX}/${sid}_`,
    );
    const paths = finishedParts(objects, video.savingSince, uploaded);
    if (!paths) {
      if (Date.now() - video.savingSince.getTime() > GIVE_UP_MS) {
        console.error(`Recording ${sid} never arrived`);
        await this.videoRepository.giveUpSaving(video.id);
      }
      return;
    }

    const saved = await this.videoRepository.finishSaving(video.id, paths);
    if (!saved) return;
    if (saved.user === DELETED_OWNER) {
      // Their account was deleted while this was on its way.
      await this.s3Service.deleteObjects(objects.map(({ key }) => key));
      for (const { id } of await this.videoRepository.findByRecording(sid)) {
        await this.videoRepository.remove(id);
      }
      return;
    }
    if (saved.processWhenSaved && !saved.deletedAt) {
      for (const part of await this.videoRepository.findByRecording(sid)) {
        if (!part.deletedAt) await this.videoQueueService.enhance(part);
      }
    }

    // Agora also writes an HLS copy (.m3u8 + .ts) that nothing uses. A failure here is no
    // harm: the cleanup script catches anything missed.
    await this.s3Service
      .deleteRecordingHls(paths[0])
      .then((n) => n && console.log(`Deleted ${n} HLS files for ${paths[0]}`))
      .catch((err) =>
        console.error('Could not delete HLS files for', paths[0], err),
      );
  }

  /**
   * Enhances one of the user's recordings: how the phone app asks, by name. `fileName` is what
   * stopRecording returned, or a stored original's name.
   */
  public async processVideo(fileName: string, userId: string): Promise<void> {
    const parts: Pick<
      Video,
      'id' | 'user' | 'videoPath' | 'savingSince' | 'deletedAt'
    >[] = await this.videoRepository.findByRecording(fileName);
    if (!parts.length) {
      const video = await this.videoRepository.findByVideoPath(
        `${RECORDINGS_PREFIX}/${fileName}`,
      );
      if (video.id !== undefined) parts.push(video as Video);
    }
    const mine = parts.filter((p) => p.user === userId && !p.deletedAt);
    if (!mine.length) throw new NotFoundException('Recording not found');
    for (const part of mine) {
      // Still saving: it's queued once the file is there.
      if (!(await this.videoRepository.processWhenSaved(part.id))) {
        await this.videoQueueService.enhance(part);
      }
    }
  }
}
