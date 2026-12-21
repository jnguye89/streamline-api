import { parseArgs, planHlsCleanup } from './cleanup-recording-hls.core';

const SID_A = '0392165ca447138a34a3b79a712170ce';
const SID_B = '015f3bc7bc4b9494708fdb8914d3f653';
const a = `videos/original/${SID_A}_host-ojwl0xm1ox`;
const b = `videos/original/${SID_B}_host-8yzqon3akfe`;

describe('planHlsCleanup', () => {
  const plan = planHlsCleanup([
    `${a}_0.mp4`,
    `${a}.m3u8`,
    `${a}_20261023014707126.ts`,
    `${a}_20261023014723461.ts`,
    `${b}.m3u8`,
    `${b}_20260523012450795.ts`,
    'videos/original/3f2c-uploaded-by-a-user.mp4',
    'videos/original/not-agora.ts',
  ]);

  it('deletes the HLS files of recordings that have an mp4, never the mp4', () => {
    expect(plan.withMp4).toEqual([
      `${a}.m3u8`,
      `${a}_20261023014707126.ts`,
      `${a}_20261023014723461.ts`,
    ]);
  });

  it('keeps recordings with no mp4 apart', () => {
    expect([...plan.withoutMp4]).toEqual([
      [b, [`${b}.m3u8`, `${b}_20260523012450795.ts`]],
    ]);
  });

  it('ignores files Agora didn’t write', () => {
    const all = [...plan.withMp4, ...[...plan.withoutMp4.values()].flat()];
    expect(all).not.toContain('videos/original/not-agora.ts');
  });

  it('doesn’t mix up channels whose names share a start', () => {
    const p = planHlsCleanup([
      `videos/original/${SID_A}_host_0.mp4`,
      `videos/original/${SID_A}_host_2_1700000000000.ts`,
    ]);
    expect(p.withMp4).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('is a dry run by default', () => {
    expect(parseArgs([])).toEqual({
      prefix: 'videos/original/',
      delete: false,
      includeWithoutMp4: false,
    });
  });

  it('rejects unknown arguments', () => {
    expect(() => parseArgs(['--yes'])).toThrow();
  });
});
