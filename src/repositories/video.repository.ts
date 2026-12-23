import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { VideoDto, VideoVisibilityDto } from 'src/dto/video.dto';
import { Video, VideoStatus } from 'src/entity/video.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { In, IsNull, LessThan, Not, Repository } from 'typeorm';

@Injectable()
export class VideoRepository {
  constructor(
    @InjectRepository(Video) private readonly videoRepo: Repository<Video>,
  ) {}

  async create(videoDto: VideoDto): Promise<VideoDto> {
    // make sure it doesn't already exist
    const entity = await this.videoRepo.find({
      where: {
        videoPath: videoDto.videoPath,
      },
    });

    if (entity.length > 0) {
      return { ...entity[0] };
    }
    // const entity = this.mapper
    const video = this.videoRepo.create({ ...videoDto });
    const savedVideo = await this.videoRepo.save(video);
    return { ...savedVideo };
  }

  /** The videos a recording was saved as, first part first, deleted ones too. */
  async findByRecording(recordingSid: string): Promise<Video[]> {
    return this.videoRepo.find({
      where: { recordingSid },
      order: { id: 'ASC' },
      withDeleted: true,
    });
  }

  /** Recordings ended before `before` whose file still hasn't arrived, deleted ones too. */
  async findStillSaving(before: Date): Promise<Video[]> {
    return this.videoRepo.find({
      where: { savingSince: LessThan(before) },
      order: { id: 'ASC' },
      withDeleted: true,
    });
  }

  /**
   * The recording's files are in S3: the video gets the first, and each further part becomes a
   * video of its own with the same settings. Null if that was already done.
   */
  async finishSaving(id: number, paths: string[]): Promise<Video | null> {
    return this.videoRepo.manager.transaction(async (manager) => {
      const claimed = await manager.update(
        Video,
        { id, savingSince: Not(IsNull()) },
        {
          videoPath: paths[0],
          savingSince: null,
          ...(paths.length > 1 && { title: `Part 1 of ${paths.length}` }),
        },
      );
      if (!claimed.affected) return null;
      const video = await manager.findOneOrFail(Video, {
        where: { id },
        withDeleted: true,
      });
      const { user, visibility, rentPriceCents, buyPriceCents } = video;
      for (const [i, videoPath] of paths.slice(1).entries()) {
        await manager.insert(Video, {
          user,
          visibility,
          rentPriceCents,
          buyPriceCents,
          videoPath,
          recordingSid: video.recordingSid,
          title: `Part ${i + 2} of ${paths.length}`,
          deletedAt: video.deletedAt,
        });
      }
      return video;
    });
  }

  /** False when the recording isn't being saved (any more). */
  async processWhenSaved(id: number): Promise<boolean> {
    const { affected } = await this.videoRepo.update(
      { id, savingSince: Not(IsNull()) },
      { processWhenSaved: true },
    );
    return !!affected;
  }

  /**
   * Marks a video as queued for enhancing. False when it already is, or is running, unless that
   * was asked for before `staleBefore`: two presses mustn't pay for it twice.
   */
  async claimForEnhancing(id: number, staleBefore: Date): Promise<boolean> {
    const { affected } = await this.videoRepo
      .createQueryBuilder()
      .update(Video)
      .set({ status: VideoStatus.QUEUED, enhanceRequestedAt: new Date() })
      .where('id = :id AND savingSince IS NULL', { id })
      .andWhere(
        '(status NOT IN (:...busy) OR enhanceRequestedAt IS NULL OR enhanceRequestedAt < :staleBefore)',
        {
          busy: [VideoStatus.QUEUED, VideoStatus.PROCESSING],
          staleBefore,
        },
      )
      .execute();
    return !!affected;
  }

  /** There was nothing to save after all. */
  async giveUpSaving(id: number): Promise<void> {
    await this.videoRepo.update({ id }, { savingSince: null });
    await this.videoRepo.softDelete(id);
  }

  /** Gone for good, unlike softDelete. */
  async remove(id: number): Promise<void> {
    await this.videoRepo.delete(id);
  }

  async findByVideoPath(path: string): Promise<VideoDto> {
    const result = await this.videoRepo.findOne({
      where: [{ videoPath: path }, { processedPath: path }],
    });
    return { ...result } as VideoDto;
  }

  /** Whether a stored file, original or processed, belongs to someone else's video (deleted ones too). */
  async isPathOwnedByAnother(path: string, userId: string): Promise<boolean> {
    return this.videoRepo.exists({
      where: [
        { videoPath: path, user: Not(userId) },
        { processedPath: path, user: Not(userId) },
      ],
      withDeleted: true,
    });
  }

  async findAll(): Promise<VideoDto[]> {
    const entity = await this.videoRepo.find();
    return [...entity];
  }

  async findAllByUserId(userId: string): Promise<VideoDto[]> {
    const result = await this.videoRepo.find({ where: { user: userId } });
    return [...result];
  }

  /** Fetches videos by id, preserving the given order and silently dropping ids that no longer exist (e.g. soft-deleted). */
  async findByIds(ids: number[]): Promise<VideoDto[]> {
    if (ids.length === 0) return [];
    const entities = await this.videoRepo.find({ where: { id: In(ids) } });
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    return ids
      .map((id) => byId.get(id))
      .filter((video): video is Video => !!video)
      .map((video) => ({ ...video }));
  }

  /** Every video the feed may serve: all but the private ones. */
  async findFeedIds(): Promise<number[]> {
    const rows = await this.videoRepo.find({
      select: ['id'],
      where: { visibility: Not(VideoVisibility.PRIVATE) },
    });
    return rows.map((row) => row.id);
  }

  async incrementViewCount(id: number, amount: number): Promise<void> {
    await this.videoRepo.increment({ id }, 'viewCount', amount);
  }

  async incrementLikeCount(id: number, amount: number): Promise<void> {
    await this.videoRepo.increment({ id }, 'likeCount', amount);
  }

  /** Bumps every active video's views by a random 1-50 and likes by a random 1-10, in one statement regardless of library size. */
  async boostAllEngagement(): Promise<void> {
    await this.videoRepo
      .createQueryBuilder()
      .update(Video)
      .set({
        viewCount: () => 'viewCount + FLOOR(1 + RAND() * 50)',
        likeCount: () => 'likeCount + FLOOR(1 + RAND() * 10)',
      })
      .where('deletedAt IS NULL')
      .execute();
  }

  async updateVisibility({ id, ...values }: VideoVisibilityDto): Promise<void> {
    await this.videoRepo.update({ id }, values);
  }

  /** Records lengths the owner's app read, only for their own videos that don't have one yet. */
  async fillMissingDurations(
    userId: string,
    durations: Map<number, number>,
  ): Promise<void> {
    await Promise.all(
      [...durations].map(([id, durationSeconds]) =>
        this.videoRepo.update(
          { id, user: userId, durationSeconds: IsNull() },
          { durationSeconds },
        ),
      ),
    );
  }

  /** Videos with no length saved yet (not deleted ones), oldest first. */
  async findMissingDurations(
    limit?: number,
  ): Promise<Pick<Video, 'id' | 'videoPath' | 'processedPath'>[]> {
    return this.videoRepo.find({
      select: ['id', 'videoPath', 'processedPath'],
      where: { durationSeconds: IsNull(), savingSince: IsNull() },
      order: { id: 'ASC' },
      take: limit,
    });
  }

  /** Saves a length, unless one was saved in the meantime. */
  async setMissingDuration(id: number, durationSeconds: number): Promise<void> {
    await this.videoRepo.update(
      { id, durationSeconds: IsNull() },
      { durationSeconds },
    );
  }

  /** The length the processing worker read from the file. */
  async setDurationByPath(
    videoPath: string,
    durationSeconds: number,
  ): Promise<void> {
    await this.videoRepo.update({ videoPath }, { durationSeconds });
  }

  async softDelete(id: number): Promise<void> {
    console.log('repo', id);
    await this.videoRepo.softDelete(id);
  }

  async updateProcessingStatus(
    videoPath: string,
    status: VideoStatus,
    processedPath?: string,
  ): Promise<void> {
    await this.videoRepo.update(
      { videoPath },
      { status, ...(processedPath !== undefined ? { processedPath } : {}) },
    );
  }
}
