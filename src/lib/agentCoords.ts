export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

function finiteSize(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function mapPoint(point: Point, source: Size, target: Size): Point | null {
  const sw = finiteSize(source?.width);
  const sh = finiteSize(source?.height);
  const tw = finiteSize(target?.width);
  const th = finiteSize(target?.height);
  if (!sw || !sh || !tw || !th) return null;
  const rawX = Number(point?.x);
  const rawY = Number(point?.y);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null;
  return {
    x: Math.min(tw - 1, Math.max(0, Math.round((rawX / sw) * tw))),
    y: Math.min(th - 1, Math.max(0, Math.round((rawY / sh) * th))),
  };
}

export function remoteToCss(point: Point, rect: RectLike, remote: Size) {
  const rw = finiteSize(remote?.width);
  const rh = finiteSize(remote?.height);
  const rectW = finiteSize(rect?.width);
  const rectH = finiteSize(rect?.height);
  if (!rw || !rh || !rectW || !rectH) return null;
  const mapped = mapPoint(point, { width: rw, height: rh }, { width: rectW, height: rectH });
  if (!mapped) return null;
  return {
    x: (Number(rect.left) || 0) + mapped.x,
    y: (Number(rect.top) || 0) + mapped.y,
    localX: mapped.x,
    localY: mapped.y,
  };
}

export function cssToRemote(point: Point, rect: RectLike, remote: Size): Point | null {
  const rw = finiteSize(remote?.width);
  const rh = finiteSize(remote?.height);
  const rectW = finiteSize(rect?.width);
  const rectH = finiteSize(rect?.height);
  if (!rw || !rh || !rectW || !rectH) return null;
  const localX = Number(point?.x) - (Number(rect.left) || 0);
  const localY = Number(point?.y) - (Number(rect.top) || 0);
  return mapPoint({ x: localX, y: localY }, { width: rectW, height: rectH }, { width: rw, height: rh });
}

export function screenshotToRemote(point: Point, shot: { imageWidth?: number; imageHeight?: number; remoteWidth?: number; remoteHeight?: number } | null): Point | null {
  if (!shot) return null;
  const srcW = finiteSize(shot.imageWidth) || finiteSize(shot.remoteWidth);
  const srcH = finiteSize(shot.imageHeight) || finiteSize(shot.remoteHeight);
  const dstW = finiteSize(shot.remoteWidth) || srcW;
  const dstH = finiteSize(shot.remoteHeight) || srcH;
  return mapPoint(point, { width: srcW, height: srcH }, { width: dstW, height: dstH });
}
