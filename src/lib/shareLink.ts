/** 短縮リンクについて、画面とサーバーで共有する決まりごと */

/** 短縮リンクを使える日数。変えるときはプライバシーポリシーの本文も直すこと */
export const SHARE_LINK_DAYS = 90;

/** 短縮リンクのパス */
export function shareLinkPath(id: string): string {
  return `/s/${id}`;
}
