import { Injectable } from '@nestjs/common';
import { AgoraTokenService } from './agora-token.service';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { PodcastRepository } from 'src/repositories/podcast.repository';
import { Podcast } from 'src/entity/podcast.entity';
import { AgoraStopResponseDto } from 'src/dto/agora-stop-response.dto';
import { VideoRepository } from 'src/repositories/video.repository';
import { VideoDto } from 'src/dto/video.dto';
import { AgoraStreamRepository } from 'src/repositories/agora-stream.repository';
import { VideoQueueService } from 'src/services/video-queue.service';
import { S3Service } from 'src/services/third-party/s3.service';

@Injectable()
export class AgoraRecordingService {
  private baseUrl = 'https://api.agora.io/v1/apps';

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
          fileNamePrefix: ['videos', 'original'],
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

  /** Ends the recording and saves it as a video, for whoever the live was set to. */
  async stopRecording(channelName: string): Promise<string | undefined> {
    const podcast = await this.podcastRepository.getPodcast(channelName);
    const url = `${this.baseUrl}/${process.env.AGORA_APP_ID}/cloud_recording/resourceid/${encodeURIComponent(podcast.resourceId)}/sid/${podcast.sid}/mode/mix/stop`;

    const payload = {
      cname: channelName,
      uid: `${podcast.recordingUid}`,
      clientRequest: {},
    };
    //console.log('stopping recording payload: ', payload);
    const { data } = await firstValueFrom(
      this.http.post<AgoraStopResponseDto>(url, payload, {
        headers: {
          Authorization: `Basic ${this.agoraTokenService.createBasicAuthToken()}`,
        },
      }),
    );

    const videoPath = data.serverResponse.fileList.find((f) =>
      f.fileName.endsWith('.mp4'),
    )?.fileName;

    if (!videoPath) {
      console.error(
        'No MP4 file found in Agora response:',
        data.serverResponse.fileList,
      );
      throw new Error('Recording stopped but no MP4 file found');
    }

    const stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    const videoDto = {
      user: podcast.auth0UserId,
      videoPath: videoPath,
      ...(stream && {
        visibility: stream.visibility,
        rentPriceCents: stream.rentPriceCents,
        buyPriceCents: stream.buyPriceCents,
      }),
    } as VideoDto;
    //console.log('creating s3 video record: ', videoDto);
    await this.videoRepository.create(videoDto);

    // Agora also writes an HLS copy (.m3u8 + .ts) that nothing uses. Deleted in the background:
    // a failure here mustn't fail ending the live, and the cleanup script catches anything missed.
    void this.s3Service
      .deleteRecordingHls(videoPath)
      .then((n) => n && console.log(`Deleted ${n} HLS files for ${videoPath}`))
      .catch((err) =>
        console.error('Could not delete HLS files for', videoPath, err),
      );

    return videoPath.split('/').findLast(() => true); // extract file name from path;
  }

  public async processVideo(fileName: string) {
    console.log('queuing video processing job for: ', fileName);

    if (!fileName) {
      // console.error('No MP4 file found in Agora response:', data.serverResponse.fileList);
      throw new Error('Recording stopped but no MP4 file found');
    }

    // TODO: check for feature flag on user table (or wherever else features will be stored)
    await this.videoQueueService.enqueueVideoProcessing(fileName); // extract videoId from path
  }
}
