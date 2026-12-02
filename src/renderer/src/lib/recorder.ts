// Screen video recorder: getUserMedia on a desktopCapturer source, optional
// mic + system audio, MediaRecorder (vp9/opus webm), chunks streamed to the
// server per-chunk so large recordings never sit in renderer memory.
import { api, apiUrl, getToken } from '../api/client';
import type { Video } from '../../../shared/types';

export interface RecorderOpts {
  workspaceId: string;
  sessionId?: string;
  guideId?: string;
  title?: string;
  micDeviceId?: string | null;
  systemAudio?: boolean;
  onTick?: (secs: number, paused: boolean) => void;
}

export class VideoRecorder {
  videoId: string | null = null;
  private stream: MediaStream | null = null;
  private rec: MediaRecorder | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private startTs = 0;
  private pausedAccum = 0;
  private pausedAt = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  paused = false;
  private opts: RecorderOpts;
  private chunkChain: Promise<unknown> = Promise.resolve();

  constructor(opts: RecorderOpts) {
    this.opts = opts;
  }

  /** Attach a preview element (optional). */
  attachPreview(el: HTMLVideoElement): void {
    this.videoEl = el;
    if (this.stream) { el.srcObject = this.stream; void el.play().catch(() => undefined); }
  }

  async prepare(sourceId: string): Promise<void> {
    // Electron: select the source in main, then getDisplayMedia resolves to
    // it (with loopback audio on Windows when requested).
    if (window.kraeon?.video) {
      await window.kraeon.video.pick(sourceId, !!this.opts.systemAudio);
      this.stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: !!this.opts.systemAudio,
      });
    } else {
      this.stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: !!this.opts.systemAudio,
      });
    }
    if (this.opts.micDeviceId) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { exact: this.opts.micDeviceId } },
        });
        mic.getAudioTracks().forEach((t) => this.stream!.addTrack(t));
      } catch { /* mic denied — continue without */ }
    }
    if (this.videoEl) { this.videoEl.srcObject = this.stream; void this.videoEl.play().catch(() => undefined); }
  }

  async start(): Promise<void> {
    if (!this.stream) throw new Error('prepare() first');
    const { video } = await api<{ video: Video }>('/api/videos', {
      method: 'POST',
      body: {
        workspaceId: this.opts.workspaceId,
        sessionId: this.opts.sessionId,
        guideId: this.opts.guideId,
        title: this.opts.title ?? 'Screen recording',
      },
    });
    this.videoId = video.id;
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus' : 'video/webm';
    this.rec = new MediaRecorder(this.stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
    this.rec.ondataavailable = (e) => {
      if (!e.data.size || !this.videoId) return;
      const id = this.videoId;
      this.chunkChain = this.chunkChain.then(() =>
        e.data.arrayBuffer().then(async (buf) => {
          const token = getToken();
          return fetch(await apiUrl(`/api/videos/${id}/chunk`), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            credentials: 'include',
            body: buf,
          });
        }),
      );
    };
    this.startTs = Date.now();
    this.pausedAccum = 0;
    this.paused = false;
    this.rec.start(1000);
    this.ticker = setInterval(() => {
      this.opts.onTick?.(this.elapsedSecs(), this.paused);
    }, 500);
  }

  elapsedSecs(): number {
    if (!this.startTs) return 0;
    const now = this.paused ? this.pausedAt : Date.now();
    return Math.max(0, Math.round((now - this.startTs - this.pausedAccum) / 1000));
  }

  pause(): void {
    if (!this.rec || this.paused) return;
    this.rec.pause();
    this.paused = true;
    this.pausedAt = Date.now();
  }

  resume(): void {
    if (!this.rec || !this.paused) return;
    this.rec.resume();
    this.pausedAccum += Date.now() - this.pausedAt;
    this.paused = false;
  }

  /** Stop everything and remove the partial file/row. */
  async discard(): Promise<void> {
    const id = this.videoId;
    this.cleanup();
    if (id) await api(`/api/videos/${id}`, { method: 'DELETE' }).catch(() => undefined);
  }

  async finish(): Promise<Video | null> {
    if (!this.rec || !this.videoId) return null;
    const id = this.videoId;
    const duration = this.elapsedSecs() * 1000;
    const rec = this.rec;
    await new Promise<void>((res) => {
      rec.onstop = () => res();
      if (rec.state !== 'inactive') rec.stop();
      else res();
    });
    await this.chunkChain;
    // thumbnail from preview, else first frame of the saved file
    let thumb: string | undefined;
    if (this.videoEl && this.videoEl.videoWidth) {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = Math.round((320 / this.videoEl.videoWidth) * this.videoEl.videoHeight);
      c.getContext('2d')!.drawImage(this.videoEl, 0, 0, c.width, c.height);
      thumb = c.toDataURL('image/png');
    } else {
      try {
        const v = document.createElement('video');
        v.muted = true;
        v.src = `${await apiUrl(`/api/videos/${id}/file`)}${getToken() ? `?token=${encodeURIComponent(getToken()!)}` : ''}`;
        await new Promise<void>((res) => { v.onloadeddata = () => res(); v.onerror = () => res(); });
        v.currentTime = 0.2;
        await new Promise<void>((res) => { v.onseeked = () => res(); setTimeout(res, 2000); });
        if (v.videoWidth) {
          const c = document.createElement('canvas');
          c.width = 320;
          c.height = Math.round((320 / v.videoWidth) * v.videoHeight);
          c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
          thumb = c.toDataURL('image/png');
        }
      } catch { /* thumbnail optional */ }
    }
    const track = this.stream?.getVideoTracks()[0]?.getSettings();
    const { video } = await api<{ video: Video }>(`/api/videos/${id}/finish`, {
      method: 'POST',
      body: {
        durationMs: duration,
        width: track?.width,
        height: track?.height,
        thumbnailDataUrl: thumb,
      },
    });
    this.cleanup();
    return video;
  }

  private cleanup(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.rec = null;
    if (this.videoEl) this.videoEl.srcObject = null;
  }
}

export async function listAudioInputs(): Promise<{ id: string; label: string }[]> {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs
      .filter((d) => d.kind === 'audioinput')
      .map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' }));
  } catch {
    return [];
  }
}
