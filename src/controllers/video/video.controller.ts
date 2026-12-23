import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Param,
  Query,
  Body,
  UseGuards,
  NotFoundException,
} from '@nestjs/common';
import { Public } from './../../auth/public.decorator';
import { User } from './../../auth/user.decorator';
import { OptionalUser } from './../../auth/optional-user.decorator';
import { OptionalJwtAuthGuard } from './../../auth/optional-jwt-auth.guard';
import { UserModel } from 'src/models/user.model';
import { VideoService } from 'src/services/video.service';
import {
  UpdateVideoVisibilityDto,
  VideoDto,
  VideoVisibilityDto,
} from 'src/dto/video.dto';
import type { Enhancement } from 'src/services/enhancement';
import { IvsService } from 'src/services/third-party/ivs.services';

@Controller('video')
export class VideoController {
  constructor(
    private videoService: VideoService,
    private ivsService: IvsService,
  ) {}

  @Get()
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getAllVideos(
    @OptionalUser() user: UserModel | null,
    @Query('limit') limit?: string,
  ): Promise<VideoDto[]> {
    return await this.videoService.getAllVideos(
      user?.userId,
      limit ? Number(limit) : undefined,
    );
  }

  @Get('continue-watching')
  async getContinueWatching(@User() user: UserModel): Promise<VideoDto | null> {
    return await this.videoService.getContinueWatching(user.userId);
  }

  @Get('user/:id')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getUserVideos(
    @OptionalUser() user: UserModel | null,
    @Param('id') id: string,
  ): Promise<VideoDto[]> {
    return await this.videoService.getDbVideosByUserId(id, user?.userId);
  }

  @Get('status')
  @Public()
  async checkLive() {
    const channelArn =
      'arn:aws:ivs:us-west-2:578074109079:channel/kqI34tnoji5s';
    const isLive = await this.ivsService.isStreamLive(channelArn);
    return { isLive };
  }

  // Must stay after the literal-path GET routes above ('continue-watching',
  // 'user/:id', 'status') - Nest matches routes in declaration order, so a
  // ':id' route declared earlier would swallow those requests instead
  // (e.g. GET /video/status would bind status to :id here).
  @Get(':id')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getVideoById(
    @OptionalUser() user: UserModel | null,
    @Param('id') id: string,
  ): Promise<VideoDto> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) {
      throw new NotFoundException('Video not found');
    }
    const video = await this.videoService.getVideoById(videoId, user?.userId);
    if (!video) {
      throw new NotFoundException('Video not found');
    }
    return video;
  }

  @Post()
  async createVideo(
    @User() user: UserModel,
    @Body() body: { key: string },
  ): Promise<VideoDto> {
    return await this.videoService.uploadVideoToDb({
      user: user.userId,
      videoPath: body.key,
    });
  }

  /** PATCH /video/42/visibility { visibility, rentPriceCents?, buyPriceCents? } */
  @Patch(':id/visibility')
  async setVisibility(
    @User() user: UserModel,
    @Param('id') id: string,
    @Body() body: UpdateVideoVisibilityDto,
  ): Promise<VideoVisibilityDto> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) throw new NotFoundException('Video not found');
    return await this.videoService.setVisibility(videoId, user.userId, body);
  }

  /** Cleans up its sound and picture in the background; the owner's `enhancement` says how far. */
  @Post(':id/enhance')
  @HttpCode(200)
  async enhance(
    @User() user: UserModel,
    @Param('id') id: string,
  ): Promise<{ enhancement: Enhancement }> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) throw new NotFoundException('Video not found');
    return {
      enhancement: await this.videoService.enhance(videoId, user.userId),
    };
  }

  @Delete(':id')
  @HttpCode(204)
  async deleteVideo(
    @User() user: UserModel,
    @Param('id') id: string,
  ): Promise<void> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) throw new NotFoundException('Video not found');
    await this.videoService.deleteOwnVideo(videoId, user.userId);
  }

  @Post(':id/progress')
  @HttpCode(204)
  async updateProgress(
    @User() user: UserModel,
    @Param('id') id: string,
    @Body() body: { timestamp: number },
  ): Promise<void> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) {
      return;
    }
    await this.videoService.saveProgress(user.userId, videoId, body.timestamp);
  }

  @Post(':id/view')
  @Public()
  @HttpCode(204)
  async recordView(@Param('id') id: string): Promise<void> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) {
      return;
    }
    await this.videoService.recordView(videoId);
  }

  @Post(':id/like')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @HttpCode(204)
  async recordLike(
    @OptionalUser() user: UserModel | null,
    @Param('id') id: string,
  ): Promise<void> {
    const videoId = this.parseVideoId(id);
    if (videoId === null) {
      return;
    }
    await this.videoService.recordLike(videoId, user?.userId);
  }

  /** YouTube-sourced videos have no DB row (identified by a YouTube externalId, not a numeric id), so there's nothing to track. */
  private parseVideoId(id: string): number | null {
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) {
      return null;
    }
    return numericId;
  }

  @Post('presign')
  async getUploadPresignedUrl(
    @Body() body: { fileName: string; mimeType: string },
  ) {
    const result = await this.videoService.generateUploadUrl(
      body.fileName,
      body.mimeType,
      'videos/original',
    );
    return result; // returns { uploadUrl, key }
  }
}
