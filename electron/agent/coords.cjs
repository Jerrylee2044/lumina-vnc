function finiteSize(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function mapPoint(point, source, target) {
  const sw = finiteSize(source && source.width);
  const sh = finiteSize(source && source.height);
  const tw = finiteSize(target && target.width);
  const th = finiteSize(target && target.height);
  if (!sw || !sh || !tw || !th) return null;
  const rawX = Number(point && point.x);
  const rawY = Number(point && point.y);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null;
  return {
    x: Math.min(tw - 1, Math.max(0, Math.round((rawX / sw) * tw))),
    y: Math.min(th - 1, Math.max(0, Math.round((rawY / sh) * th))),
  };
}

function cssToRemote(point, rect, remote) {
  const rw = finiteSize(remote && remote.width);
  const rh = finiteSize(remote && remote.height);
  const rectW = finiteSize(rect && rect.width);
  const rectH = finiteSize(rect && rect.height);
  if (!rw || !rh || !rectW || !rectH) return null;
  const left = Number(rect.left) || 0;
  const top = Number(rect.top) || 0;
  const localX = Number(point && point.x) - left;
  const localY = Number(point && point.y) - top;
  return mapPoint({ x: localX, y: localY }, { width: rectW, height: rectH }, { width: rw, height: rh });
}

function remoteToCss(point, rect, remote) {
  const rw = finiteSize(remote && remote.width);
  const rh = finiteSize(remote && remote.height);
  const rectW = finiteSize(rect && rect.width);
  const rectH = finiteSize(rect && rect.height);
  if (!rw || !rh || !rectW || !rectH) return null;
  const left = Number(rect.left) || 0;
  const top = Number(rect.top) || 0;
  const mapped = mapPoint(point, { width: rw, height: rh }, { width: rectW, height: rectH });
  if (!mapped) return null;
  return { x: left + mapped.x, y: top + mapped.y, localX: mapped.x, localY: mapped.y };
}

function normalizeRemotePoint(point, remote, fallback = null) {
  const rw = finiteSize(remote && remote.width);
  const rh = finiteSize(remote && remote.height);
  if (point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) && rw && rh) {
    return { x: clamp(Math.round(Number(point.x)), 0, rw - 1), y: clamp(Math.round(Number(point.y)), 0, rh - 1) };
  }
  if (fallback && Number.isFinite(Number(fallback.x)) && Number.isFinite(Number(fallback.y)) && rw && rh) {
    return { x: clamp(Math.round(Number(fallback.x)), 0, rw - 1), y: clamp(Math.round(Number(fallback.y)), 0, rh - 1) };
  }
  return null;
}

function screenshotToRemote(point, shot) {
  if (!shot) return null;
  const srcW = finiteSize(shot.imageWidth) || finiteSize(shot.remoteWidth);
  const srcH = finiteSize(shot.imageHeight) || finiteSize(shot.remoteHeight);
  const dstW = finiteSize(shot.remoteWidth) || srcW;
  const dstH = finiteSize(shot.remoteHeight) || srcH;
  return mapPoint(point, { width: srcW, height: srcH }, { width: dstW, height: dstH });
}

module.exports = { mapPoint, cssToRemote, remoteToCss, normalizeRemotePoint, screenshotToRemote, clamp };
