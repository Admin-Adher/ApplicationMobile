// Decode locally. No upload until the reviewer explicitly approves a batch.
function waitForFrame(
  video: HTMLVideoElement, ready: () => boolean, signal: AbortSignal,
): Promise<void> {
  const events = ['loadedmetadata', 'loadeddata', 'seeked', 'canplay', 'timeupdate', 'error'];
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, check);
      signal.removeEventListener('abort', check);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (signal.aborted) done(new DOMException('Aborted', 'AbortError'));
      else if (video.error) done(new Error('video_decode'));
      else if (ready()) done();
    };
    const timer = setTimeout(() => done(new Error('video_timeout')), 15_000);
    for (const event of events) video.addEventListener(event, check);
    signal.addEventListener('abort', check);
    check();
  });
}

export function clipTime(video: HTMLVideoElement, seconds: number) {
  // Seeking exactly to the end can return an empty frame in a WebView.
  const last = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.05) : seconds;
  return Math.max(0, Math.min(last, seconds));
}

// A metadata-only seek can still leave frame zero on the drawing surface
// when a WebView reopens a saved draft. Wait for a decoded frame first,
// then for this seek to finish, and let the compositor present the result.
function presentFrame(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let frame = 0;
    const finish = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      signal.removeEventListener('abort', finish);
      if (signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
      else resolve();
    };
    // Some mobile WebViews suspend animation callbacks on a hidden tab.
    const timer = setTimeout(finish, 150);
    signal.addEventListener('abort', finish, { once: true });
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
    if (signal.aborted) finish();
  });
}

export async function inspectFrame(video: HTMLVideoElement, seconds: number, signal: AbortSignal) {
  if (!Number.isFinite(seconds)) throw new Error('invalid_time');
  await waitForFrame(video, () => !video.seeking && video.readyState >= 2, signal);
  const target = clipTime(video, seconds);
  if (Math.abs(video.currentTime - target) > 0.001) {
    let sought = false;
    const onSeek = () => { sought = true; };
    video.addEventListener('seeked', onSeek);
    try {
      video.currentTime = target;
      await waitForFrame(video, () => sought && !video.seeking && video.readyState >= 2, signal);
    } finally { video.removeEventListener('seeked', onSeek); }
  }
  await presentFrame(signal);
  if (Math.abs(video.currentTime - target) > 0.3) throw new Error('frame_mismatch');
  return snapshot(video);
}

export async function snapshot(video: HTMLVideoElement) {
  if (video.seeking || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error('no_frame');
  }
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * ratio));
  canvas.height = Math.max(1, Math.round(video.videoHeight * ratio));
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no_context');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob?.size && blob.size <= 1.5 * 1024 * 1024 && blob.type === 'image/jpeg') resolve(blob);
        else reject(new Error('no_photo'));
      }, 'image/jpeg', 0.86);
    });
  } finally {
    canvas.width = canvas.height = 0;
  }
}
