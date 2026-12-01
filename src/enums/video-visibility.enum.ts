/**
 * Who can watch a video. Private is enforced (see VideoService); the others are
 * labels for now, so anyone can watch those.
 */
export enum VideoVisibility {
  PRIVATE = 'private',
  FREE = 'free',
  FREE_ADS = 'free_ads',
  SUBSCRIBERS = 'subscribers',
  RENT_BUY = 'rent_buy',
}
