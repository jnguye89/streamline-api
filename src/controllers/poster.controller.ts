import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { User } from 'src/auth/user.decorator';
import {
  CreatePosterDto,
  MyPostersDto,
  PosterDto,
  PosterTvDto,
  UpdatePosterDto,
} from 'src/dto/poster.dto';
import { UserModel } from 'src/models/user.model';
import { POSTER_FILE_MAX_BYTES } from 'src/services/poster-rules';
import { PosterService } from 'src/services/poster.service';

@Controller('poster')
export class PosterController {
  constructor(private posterService: PosterService) {}

  /** GET /poster/mine — all your posters, to set them up. */
  @Get('mine')
  async listMine(@User() user: UserModel): Promise<MyPostersDto> {
    return this.posterService.listMine(user.userId);
  }

  /**
   * GET /poster/tv — what your TV should show: the poster on it and any taking turns with it.
   * A TV reads this when it starts or reconnects, then follows "poster:tv" on the /ws socket.
   */
  @Get('tv')
  async tv(@User() user: UserModel): Promise<PosterTvDto> {
    return this.posterService.tvState(user.userId);
  }

  /** POST /poster/mine { name? } — a new, empty poster; 409 at the most you can have. */
  @Post('mine')
  async create(
    @User() user: UserModel,
    @Body() body: CreatePosterDto,
  ): Promise<PosterDto> {
    return this.posterService.create(user.userId, body);
  }

  /**
   * PATCH /poster/mine/:id { name?, secondsPerPicture?, alternate?, loop?, onTv?, itemIds?,
   * currentItemId? }. itemIds is the new order; a picture left out is deleted.
   */
  @Patch('mine/:id')
  async update(
    @User() user: UserModel,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdatePosterDto,
  ): Promise<PosterDto> {
    return this.posterService.update(user.userId, id, body);
  }

  /** DELETE /poster/mine/:id — deletes one of your posters and its pictures. */
  @Delete('mine/:id')
  @HttpCode(204)
  async remove(
    @User() user: UserModel,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.posterService.remove(user.userId, id);
  }

  /** POST /poster/mine/:id/items (multipart, field "file") — adds a picture or video. */
  @Post('mine/:id/items')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: POSTER_FILE_MAX_BYTES } }),
  )
  async addItem(
    @User() user: UserModel,
    @Param('id', ParseIntPipe) id: number,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<PosterDto> {
    return this.posterService.addItem(user.userId, id, file);
  }
}
