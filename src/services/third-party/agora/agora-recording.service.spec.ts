import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import {
  AgoraRecordingService,
  DELETED_OWNER,
} from './agora-recording.service';

const sid = 'a'.repeat(32);
const file = (n: number) => `videos/original/${sid}_host-1_${n}.mp4`;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const MINUTE = 60_000;

function setUp(options: {
  stream?: object | null;
  /** Agora's answer to stop. */
  stop?: () => unknown;
  /** Files in S3, by how many minutes ago they were written. */
  files?: Record<string, number>;
  saved?: object;
  existing?: object[];
}) {
  const objects = Object.entries(options.files ?? {}).map(([key, ago]) => ({
    key,
    modified: new Date(Date.now() - ago * MINUTE),
  }));
  const videos = {
    create: jest.fn(() => Promise.resolve({ id: 7 })),
    findByRecording: jest.fn(() => Promise.resolve(options.existing ?? [])),
    findStillSaving: jest.fn((): Promise<object[]> => Promise.resolve([])),
    finishSaving: jest.fn(() =>
      Promise.resolve({ user: 'auth0|me', ...options.saved }),
    ),
    processWhenSaved: jest.fn(() => Promise.resolve(false)),
    findByVideoPath: jest.fn((): Promise<object> => Promise.resolve({})),
    giveUpSaving: jest.fn(() => Promise.resolve()),
    remove: jest.fn(() => Promise.resolve()),
  };
  const s3 = {
    listObjects: jest.fn(() => Promise.resolve(objects)),
    deleteObjects: jest.fn(() => Promise.resolve()),
    deleteRecordingHls: jest.fn(() => Promise.resolve(0)),
  };
  const post = jest.fn(
    options.stop ??
      (() =>
        of({
          data: { serverResponse: { fileList: [{ fileName: file(0) }] } },
        })),
  );
  const queue = { enhance: jest.fn(() => Promise.resolve()) };
  const service = new AgoraRecordingService(
    { createBasicAuthToken: () => 'x' } as never,
    { post } as never,
    {
      getPodcast: () =>
        Promise.resolve({
          auth0UserId: 'auth0|me',
          channelName: 'host-1',
          resourceId: 'r',
          sid,
          recordingUid: 1,
        }),
    } as never,
    videos as never,
    queue as never,
    {
      findByChannelName: () => Promise.resolve(options.stream ?? null),
    } as never,
    s3 as never,
  );
  /** A recording ended this many minutes ago that hasn't been finished. */
  const stillSaving = (ago: number) =>
    videos.findStillSaving.mockResolvedValue([
      {
        id: 7,
        recordingSid: sid,
        savingSince: new Date(Date.now() - ago * MINUTE),
      },
    ]);
  return { service, videos, s3, post, queue, stillSaving };
}

describe('AgoraRecordingService: ending a recording', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('saves the video without waiting for Agora, with the live’s type and prices', async () => {
    const chosen = {
      visibility: VideoVisibility.RENT_BUY,
      rentPriceCents: 299,
      buyPriceCents: null,
    };
    const { service, videos } = setUp({
      stream: { id: 3, status: 'ended', ...chosen },
      stop: () => ({ subscribe: () => undefined }), // never answers
    });
    expect(await service.stopRecording('host-1')).toEqual({
      filename: sid,
      videoId: 7,
    });
    expect(videos.create).toHaveBeenCalledWith({
      user: 'auth0|me',
      videoPath: `videos/original/${sid}`,
      recordingSid: sid,
      savingSince: expect.any(Date) as Date,
      ...chosen,
    });
  });

  it('gives it the file as soon as Agora has uploaded it', async () => {
    const { service, videos, s3 } = setUp({ files: { [file(0)]: 0 } });
    await service.stopRecording('host-1');
    await flush();
    expect(videos.finishSaving).toHaveBeenCalledWith(7, [file(0)]);
    expect(s3.deleteRecordingHls).toHaveBeenCalledWith(file(0));
  });

  it('keeps the video when Agora takes too long, and finishes it later', async () => {
    const { service, videos, stillSaving } = setUp({
      stop: () => throwError(() => new Error('timeout of 30000ms exceeded')),
      files: { [file(0)]: 2 },
    });
    expect((await service.stopRecording('host-1')).videoId).toBe(7);
    await flush();
    expect(videos.finishSaving).not.toHaveBeenCalled();
    expect(videos.giveUpSaving).not.toHaveBeenCalled();

    stillSaving(5);
    await service.finishRecordings();
    expect(videos.finishSaving).toHaveBeenCalledWith(7, [file(0)]);
  });

  it('keeps waiting while there is no file, for two days', async () => {
    const { service, videos, stillSaving } = setUp({});
    stillSaving(47 * 60);
    await service.finishRecordings();
    expect(videos.giveUpSaving).not.toHaveBeenCalled();
    stillSaving(50 * 60);
    await service.finishRecordings();
    expect(videos.giveUpSaving).toHaveBeenCalledWith(7);
  });

  it('drops the video when nothing was recorded', async () => {
    const { service, videos } = setUp({
      stop: () => of({ data: { code: 435 } }),
    });
    await service.stopRecording('host-1');
    await flush();
    expect(videos.giveUpSaving).toHaveBeenCalledWith(7);
  });

  it('saves it once when ended twice', async () => {
    const { service, videos, post } = setUp({ existing: [{ id: 9 }] });
    expect(await service.stopRecording('host-1')).toEqual({
      filename: sid,
      videoId: 9,
    });
    expect(videos.create).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('enhances every part once saved, if that was asked for', async () => {
    const parts = [
      { id: 7, videoPath: file(0) },
      { id: 8, videoPath: file(1) },
    ];
    const { service, queue, stillSaving } = setUp({
      files: { [file(1)]: 2, [file(0)]: 180 },
      saved: { processWhenSaved: true },
      existing: parts,
    });
    stillSaving(5);
    await service.finishRecordings();
    expect(queue.enhance.mock.calls).toEqual(parts.map((part) => [part]));
  });

  it('deletes the files of someone whose account is gone', async () => {
    const { service, s3, videos, stillSaving } = setUp({
      files: { [file(0)]: 2, [`videos/original/${sid}_host-1.m3u8`]: 2 },
      saved: { user: DELETED_OWNER, processWhenSaved: true },
      existing: [{ id: 7 }],
    });
    stillSaving(5);
    await service.finishRecordings();
    expect(s3.deleteObjects).toHaveBeenCalledWith([
      file(0),
      `videos/original/${sid}_host-1.m3u8`,
    ]);
    expect(videos.remove).toHaveBeenCalledWith(7);
  });
});

describe('AgoraRecordingService: enhancing by name', () => {
  const user = 'auth0|me';

  it('waits for the file while it is still saving', async () => {
    const { service, videos, queue } = setUp({ existing: [{ id: 7, user }] });
    videos.processWhenSaved.mockResolvedValue(true);
    await service.processVideo(sid, user);
    expect(videos.processWhenSaved).toHaveBeenCalledWith(7);
    expect(queue.enhance).not.toHaveBeenCalled();
  });

  it('queues the parts that weren’t deleted, or an older recording by file', async () => {
    const part = { id: 7, user, videoPath: file(0) };
    const { service, queue } = setUp({
      existing: [part, { id: 8, user, deletedAt: new Date() }],
    });
    await service.processVideo(sid, user);
    expect(queue.enhance.mock.calls).toEqual([[part]]);

    const older = setUp({});
    older.videos.findByVideoPath.mockResolvedValue(part);
    await older.service.processVideo('old.mp4', user);
    expect(older.videos.findByVideoPath).toHaveBeenCalledWith(
      'videos/original/old.mp4',
    );
    expect(older.queue.enhance).toHaveBeenCalledWith(part);
  });

  it('refuses someone else’s recording', async () => {
    const { service, queue } = setUp({ existing: [{ id: 7, user: 'other' }] });
    await expect(service.processVideo(sid, user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(queue.enhance).not.toHaveBeenCalled();
  });
});

describe('AgoraRecordingService: calls', () => {
  it('never starts recording a call', async () => {
    const { service, post } = setUp({});
    await expect(
      service.getResourceId('call_1', 'auth0|me'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.startRecording('call_1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(post).not.toHaveBeenCalled();
  });
});
