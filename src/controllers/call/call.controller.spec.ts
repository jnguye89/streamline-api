import { ForbiddenException } from '@nestjs/common';
import { CallController } from './call.controller';

describe('CallController: viewer tokens', () => {
  const createViewerTokens = jest.fn(() => 'token');
  const controller = new CallController(
    { createViewerTokens } as never,
    {} as never,
    {} as never,
  );

  it('lets people watch a live', () => {
    expect(controller.createAnonymousToken({ channel: 'host-1' })).toBe(
      'token',
    );
  });

  it.each(['call_1', 'podcast_1'])('refuses viewers for %s', (channel) => {
    createViewerTokens.mockClear();
    expect(() => controller.createAnonymousToken({ channel })).toThrow(
      ForbiddenException,
    );
    expect(createViewerTokens).not.toHaveBeenCalled();
  });
});
