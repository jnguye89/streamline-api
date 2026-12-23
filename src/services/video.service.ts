import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { isAdmin } from 'src/auth/admin';
import { ModerationRepository } from 'src/repositories/moderation.repository';
import { S3Service } from './third-party/s3.service';
import { VideoRepository } from 'src/repositories/video.repository';
import { VideoProgressRepository } from 'src/repositories/video-progress.repository';
import { VideoLikeRepository } from 'src/repositories/video-like.repository';
import { VideoFeedRepository } from 'src/repositories/video-feed.repository';
import { YoutubeVideoCacheRepository } from 'src/repositories/youtube-video-cache.repository';
import {
  UpdateVideoVisibilityDto,
  VideoDto,
  VideoVisibilityDto,
} from 'src/dto/video.dto';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { resolveVisibility } from './video-visibility';
import { YoutubeVideoDto } from 'src/dto/youtube-video.dto';
import { ChannelRepository } from 'src/repositories/channel.repository';
import { SubscriptionRepository } from 'src/repositories/subscription.repository';
import { isLockedVideo, lockedCopy } from './watch-access';
import { Enhancement, enhancementOf } from './enhancement';
import { VideoQueueService } from './video-queue.service';

const DEFAULT_FEED_LIMIT = 20;
const MAX_FEED_LIMIT = 100;
const YOUTUBE_SHARE_RATIO = 0.25;

function randomEngagementAmount(): number {
  return Math.floor(Math.random() * 100) + 1;
}

/** Private videos are for their owner; everyone else is treated as if they don't exist. */
function canWatch(video: VideoDto, userId?: string): boolean {
  return (
    (video.visibility !== VideoVisibility.PRIVATE && !video.savingSince) ||
    (!!userId && video.user === userId)
  );
}

/** Before the paths become links: how far enhancing it is, for its owner. */
function withEnhancement(video: VideoDto, viewerId?: string): VideoDto {
  return video.user === viewerId
    ? { ...video, enhancement: enhancementOf(video) }
    : video;
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function sampleWithoutReplacement<T>(items: T[], count: number): T[] {
  return shuffle(items).slice(0, count);
}

function toYoutubeVideoDto(video: YoutubeVideoDto): VideoDto {
  return {
    user: '',
    videoPath: video.embedUrl,
    watchUrl: video.watchUrl,
    source: 'YOUTUBE',
    externalId: video.externalId,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    viewCount: 0,
    likeCount: 0,
    resumeTimestamp: 0,
    liked: false,
  };
}

@Injectable()
export class VideoService implements OnModuleInit {
  constructor(
    private s3Service: S3Service,
    private videoRepository: VideoRepository,
    private videoProgressRepository: VideoProgressRepository,
    private videoLikeRepository: VideoLikeRepository,
    private videoFeedRepository: VideoFeedRepository,
    private youtubeVideoCacheRepository: YoutubeVideoCacheRepository,
    private moderationRepository: ModerationRepository,
    private channelRepository: ChannelRepository,
    private subscriptionRepository: SubscriptionRepository,
    private videoQueueService: VideoQueueService,
  ) {}

  async onModuleInit(): Promise<void> {
    const ids = await this.videoRepository.findFeedIds();
    await this.videoFeedRepository.seedMasterSet(ids);
  }

  /**
   * Which of these creators the viewer subscribes to: what unlocks their Subscribers videos.
   * Empty signed out.
   */
  async subscribedTo(
    viewerId: string | undefined,
    creatorIds: Iterable<string>,
  ): Promise<Set<string>> {
    const ids = [...new Set(creatorIds)].filter((id) => id !== viewerId);
    if (!viewerId || !ids.length) return new Set();
    return this.subscriptionRepository.subscribedCreatorIds(viewerId, ids);
  }

  /** subscribedTo, asking only about the owners of these videos' Subscribers videos. */
  private subscribedToOwnersOf(
    videos: VideoDto[],
    viewerId: string | undefined,
  ): Promise<Set<string>> {
    return this.subscribedTo(
      viewerId,
      videos
        .filter((v) => v.visibility === VideoVisibility.SUBSCRIBERS)
        .map((v) => v.user),
    );
  }

  async getSignedUrl(key: string): Promise<string> {
    return this.s3Service.getSignedUrl(key);
  }

  async getAllVideos(
    userId?: string,
    limit: number = DEFAULT_FEED_LIMIT,
  ): Promise<VideoDto[]> {
    const cappedLimit = Math.min(Math.max(limit, 1), MAX_FEED_LIMIT);

    const cachedYoutubeVideos =
      await this.youtubeVideoCacheRepository.getCached();
    const youtubeSlots = Math.min(
      Math.round(cappedLimit * YOUTUBE_SHARE_RATIO),
      cachedYoutubeVideos.length,
    );
    const s3Slots = cappedLimit - youtubeSlots;

    const ids = userId
      ? await this.videoFeedRepository.popRandomUnseen(userId, s3Slots)
      : await this.videoFeedRepository.popRandom(s3Slots);
    // Leave out what this viewer blocked or reported, and private videos (their own
    // too: this is the public feed). The page can come back a little short.
    const [found, hidden] = await Promise.all([
      this.videoRepository.findByIds(ids),
      this.moderationRepository.hiddenFor(userId),
    ]);
    const shown = found.filter(
      (video) =>
        video.visibility !== VideoVisibility.PRIVATE &&
        !video.savingSince &&
        !hidden.blockedUserIds.has(video.user) &&
        !hidden.reportedVideoIds.has(video.id as number),
    );
    // The feed plays as it scrolls, so Subscribers videos are only in it for subscribers.
    const subscribed = await this.subscribedToOwnersOf(shown, userId);
    const videos = shown.filter(
      (video) => !isLockedVideo(video, userId, subscribed),
    );

    const progressByVideoId = new Map<number, number>();
    let likedVideoIds = new Set<number>();
    if (userId) {
      const videoIds = videos.map((video) => video.id as number);
      const [progress, likedIds] = await Promise.all([
        this.videoProgressRepository.findByUserAndVideoIds(userId, videoIds),
        this.videoLikeRepository.findLikedVideoIds(userId, videoIds),
      ]);
      progress.forEach((entry) =>
        progressByVideoId.set(entry.videoId, entry.timestamp),
      );
      likedVideoIds = new Set(likedIds);
    }

    const s3Videos = await Promise.all(
      videos.map(async (video) => {
        const resumeTimestamp = progressByVideoId.get(video.id as number) ?? 0;
        const liked = likedVideoIds.has(video.id as number);
        return {
          ...(await this.attachSignedUrls(video)),
          source: 'S3',
          resumeTimestamp,
          liked,
        } as VideoDto;
      }),
    );

    const youtubeVideos = sampleWithoutReplacement(
      cachedYoutubeVideos,
      youtubeSlots,
    ).map(toYoutubeVideoDto);

    return shuffle([...s3Videos, ...youtubeVideos]);
  }

  /**
   * Fetch a single video by its numeric id, regardless of whether it turns
   * up in the random feed getAllVideos() would otherwise serve. That feed
   * samples randomly per request (popRandomUnseen/popRandom), so there's no
   * guarantee any specific video appears in a given page or request - which
   * matters for a client-side deep link to one exact video (e.g. the
   * "back to the video I was watching" flow after visiting a profile page)
   * that can't just wait for it to randomly turn up. Null if the video
   * doesn't exist (deleted, or a bad id), or is private and not the
   * viewer's. Admins may open a private one, to judge a report about it. A Subscribers
   * video for someone not subscribed comes back locked, without links that play it.
   */
  async getVideoById(id: number, userId?: string): Promise<VideoDto | null> {
    const [video] = await this.videoRepository.findByIds([id]);
    if (!video || (!canWatch(video, userId) && !isAdmin(userId))) return null;
    const locked = isLockedVideo(
      video,
      userId,
      await this.subscribedToOwnersOf([video], userId),
    );

    let resumeTimestamp = 0;
    let liked = false;
    if (userId) {
      const [progress, likedIds] = await Promise.all([
        this.videoProgressRepository.findByUserAndVideoIds(userId, [id]),
        this.videoLikeRepository.findLikedVideoIds(userId, [id]),
      ]);
      resumeTimestamp =
        progress.find((entry) => entry.videoId === id)?.timestamp ?? 0;
      liked = likedIds.includes(id);
    }

    return {
      ...(locked
        ? lockedCopy(video)
        : await this.attachSignedUrls(withEnhancement(video, userId))),
      source: 'S3',
      resumeTimestamp,
      liked,
    } as VideoDto;
  }

  /** The video the user last recorded progress on, for cross-device resume. Null if they've never watched anything. */
  async getContinueWatching(userId: string): Promise<VideoDto | null> {
    const progress =
      await this.videoProgressRepository.findMostRecentByUser(userId);
    if (!progress) return null;

    const [video] = await this.videoRepository.findByIds([progress.videoId]);
    if (!video || !canWatch(video, userId)) return null;
    // A Subscribers video after their subscription ended: nothing to carry on with.
    const subscribed = await this.subscribedToOwnersOf([video], userId);
    if (isLockedVideo(video, userId, subscribed)) return null;

    const likedIds = await this.videoLikeRepository.findLikedVideoIds(userId, [
      progress.videoId,
    ]);
    return {
      ...(await this.attachSignedUrls(video)),
      resumeTimestamp: progress.timestamp,
      liked: likedIds.length > 0,
    } as VideoDto;
  }

  async saveProgress(
    userId: string,
    videoId: number,
    timestamp: number,
  ): Promise<void> {
    await this.videoProgressRepository.upsertProgress(
      userId,
      videoId,
      timestamp,
    );
  }

  // Not tied to real viewer/like counts yet - each call bumps the counter by
  // a random amount to seed apparent engagement until this is wired to
  // actual per-user views/likes.
  async recordView(id: number): Promise<void> {
    await this.videoRepository.incrementViewCount(id, randomEngagementAmount());
  }

  // The count always goes up regardless of login state; the per-user "liked"
  // record (used only to show the user they've liked it before) is only
  // saved when we have an identity to attach it to.
  async recordLike(id: number, userId?: string): Promise<void> {
    await this.videoRepository.incrementLikeCount(id, randomEngagementAmount());
    if (userId) {
      await this.videoLikeRepository.markLiked(userId, id);
    }
  }

  async getVideoByPath(videoPath: string): Promise<VideoDto> {
    return await this.videoRepository.findByVideoPath(videoPath);
  }

  /**
   * A profile's videos, as the viewer (undefined: signed out) may see them. Their Subscribers
   * videos are listed locked for anyone not subscribed, so they see what subscribing gets them.
   */
  async getDbVideosByUserId(
    userId: string,
    viewerId?: string,
  ): Promise<VideoDto[]> {
    const videos = (await this.videoRepository.findAllByUserId(userId)).filter(
      (video) => canWatch(video, viewerId),
    );
    const subscribed = await this.subscribedToOwnersOf(videos, viewerId);
    return Promise.all(
      videos.map((video) =>
        isLockedVideo(video, viewerId, subscribed)
          ? lockedCopy(video)
          : this.attachSignedUrls(withEnhancement(video, viewerId)),
      ),
    );
  }

  /** A video with links that play it, for anything that hands videos to a player. */
  async withPlaybackUrls(video: VideoDto): Promise<VideoDto> {
    return { ...(await this.attachSignedUrls(video)), source: 'S3' };
  }

  private async attachSignedUrls(video: VideoDto): Promise<VideoDto> {
    // Its file hasn't arrived, so there's nothing to link to.
    if (video.savingSince) return { ...video, videoPath: '' };
    const videoPath = await this.s3Service.getSignedUrl(video.videoPath);
    if (!video.processedPath) {
      return { ...video, videoPath } as VideoDto;
    }
    const processedPath = await this.s3Service.getSignedUrl(
      video.processedPath,
    );
    return { ...video, videoPath, processedPath } as VideoDto;
  }

  /** Who can watch, and the rent/buy prices. Owner only. */
  async setVisibility(
    id: number,
    userId: string,
    update: UpdateVideoVisibilityDto,
  ): Promise<VideoVisibilityDto> {
    const [video] = await this.videoRepository.findByIds([id]);
    if (!video) throw new NotFoundException('Video not found');
    if (video.user !== userId) {
      throw new ForbiddenException('Only the owner can change this video');
    }
    const next = { id, ...resolveVisibility(update, video) };
    await this.videoRepository.updateVisibility(next);
    if (next.visibility === VideoVisibility.PRIVATE) {
      await this.videoFeedRepository.removeVideo(id);
    } else {
      await this.videoFeedRepository.addVideo(id);
    }
    await this.channelRepository.syncVideo(
      userId,
      id,
      next.visibility,
      video.visibility,
    );
    return next;
  }

  /** Starts enhancing a video, or trying again after it failed. Owner only. */
  async enhance(id: number, userId: string): Promise<Enhancement> {
    const [video] = await this.videoRepository.findByIds([id]);
    if (!video) throw new NotFoundException('Video not found');
    if (video.user !== userId) {
      throw new ForbiddenException('Only the owner can enhance this video');
    }
    const now = enhancementOf(video);
    if (!now) throw new BadRequestException('This video can’t be enhanced');
    if (now === 'done' || now === 'running') return now;
    // Still saving: it's queued once the file is there.
    if (!(await this.videoRepository.processWhenSaved(id))) {
      const [saved] = await this.videoRepository.findByIds([id]);
      if (!saved) throw new NotFoundException('Video not found');
      await this.videoQueueService.enhance({ id, videoPath: saved.videoPath });
    }
    return 'waiting';
  }

  /** Deletes a video for its owner, or for an admin. */
  async deleteOwnVideo(id: number, userId: string): Promise<void> {
    const [video] = await this.videoRepository.findByIds([id]);
    if (!video) throw new NotFoundException('Video not found');
    if (video.user !== userId && !isAdmin(userId)) {
      throw new ForbiddenException('Only the owner can delete this video');
    }
    await this.deleteVideo(id);
    await this.channelRepository.removeVideo(video.user, id);
  }

  async deleteVideo(id: number): Promise<void> {
    await this.videoRepository.softDelete(id);
    await this.videoFeedRepository.removeVideo(id);
  }

  async uploadVideoToDb(video: VideoDto): Promise<VideoDto> {
    if (typeof video.videoPath !== 'string' || !video.videoPath) {
      throw new BadRequestException('key is required');
    }
    // Registering someone else's file would hand out fresh links to it, even once private.
    if (
      await this.videoRepository.isPathOwnedByAnother(
        video.videoPath,
        video.user,
      )
    ) {
      throw new ForbiddenException('That file belongs to another video');
    }
    const existed =
      (await this.videoRepository.findByVideoPath(video.videoPath)).id !==
      undefined;
    const saved = await this.videoRepository.create(video);
    // Posting the same file again returns the existing video, which may be private.
    if (
      saved.id !== undefined &&
      saved.visibility !== VideoVisibility.PRIVATE
    ) {
      await this.videoFeedRepository.addVideo(saved.id);
      // A new upload is free: on the channel too, if its owner asked for that.
      if (!existed) {
        await this.channelRepository.syncVideo(
          video.user,
          saved.id,
          saved.visibility ?? VideoVisibility.FREE,
          undefined,
        );
      }
    }
    return saved;
  }

  public async generateUploadUrl(
    fileName: string,
    mimeType: string,
    keyRoot: string,
  ): Promise<{ uploadUrl: string; key: string }> {
    return await this.s3Service.generateUploadUrl(fileName, mimeType, keyRoot);
  }
}
