import { Body, Controller, ForbiddenException, Post } from '@nestjs/common';
import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import {
  CreateAgoraTokenDto,
  CreateViewerTokenDto,
} from 'src/dto/agora/agora-token.dto';
import { UserDto } from 'src/dto/user.dto';
import { isCallChannel, isPodcastChannel } from 'src/services/channel-kind';
import { AgoraRecordingService } from 'src/services/third-party/agora/agora-recording.service';
import { AgoraTokenService } from 'src/services/third-party/agora/agora-token.service';
import { UserService } from 'src/services/user.service';

@Controller('call')
export class CallController {
  constructor(
    private agoraTokenService: AgoraTokenService,
    private agoraRecordingService: AgoraRecordingService,
    private userService: UserService,
  ) {}

  @Post('agora/token')
  async create(@Body() dto: CreateAgoraTokenDto, @User() user: UserDto) {
    // In production, ignore incoming dto.uid and use the authenticated user id!
    // e.g. const uid = req.user.sub (Auth0)
    const userSearch = await this.userService.getAuth0User(user.userId);
    const { channel, ttlSeconds } = dto;
    const uid = dto.uid ? dto.uid : userSearch.agoraUserId;
    //console.log(dto);
    if (!uid) {
      throw new Error('User does not have an Agora User ID');
    }
    return await this.agoraTokenService.createTokens(uid, channel, ttlSeconds);
  }

  @Post('agora/viewer-token')
  @Public()
  createAnonymousToken(@Body() dto: CreateViewerTokenDto) {
    // Only lives have viewers.
    if (isCallChannel(dto.channel) || isPodcastChannel(dto.channel)) {
      throw new ForbiddenException('This channel is private');
    }
    return this.agoraTokenService.createViewerTokens(
      dto.channel,
      dto.ttlSeconds,
    );
  }

  @Post('podcast/start')
  async startPodcast(
    @Body() dto: { channelName: string },
    @User() user: UserDto,
  ) {
    // //console.log('starting recording');
    await this.agoraRecordingService.getResourceId(
      dto.channelName,
      user.userId,
    );
    await this.agoraRecordingService.startRecording(dto.channelName);
  }

  @Post('podcast/stop')
  async stopPodcast(@Body() dto: { channelName: string }) {
    //console.log('stopping recording');
    await this.agoraRecordingService.stopRecording(dto.channelName);
  }

  @Post('agora/webhook')
  @Public()
  agoraCallback() {
    return 'OK';
  }
}
