/* The website voice call: the visitor talks to Bona's AI assistant in the browser (design 2026-12-12).

   Plain WebRTC, no SDK. The browser sends its SDP offer to Bona's API (/v1/call/start); the API creates the call at
   OpenAI with Bona's key, returns OpenAI's answer, and runs the call itself on a server-side connection (instructions,
   tools, greeting, goodbye, hang-up). The browser opens no data channel and never holds a key: it sends the microphone
   and plays the assistant's voice, nothing else.

   The peer connection does not notice when the API hangs up (the 5-minute cap; checked in the 12 Dec spike), so the
   call polls /v1/call/<id>/context every 2 s: for the homes the assistant puts on screen, and for `ended`.
   The session lives in module scope (the panel controller's), so a call survives an in-site page swap. */

import { getJson, postJson, postKeepalive, statusOf, type Card, type CallContextResponse, type CallStartResponse } from './api';
import { visitorAttr } from './attr';

export type CallStatus = 'idle' | 'permission' | 'connecting' | 'live' | 'speaking' | 'ended' | 'error';
export type CallErrorKind = 'unsupported' | 'mic' | 'failed' | 'busy';

export interface CallState {
  status: CallStatus;
  callId: string | null;
  muted: boolean;
  /** When the audio connected: the timer counts from here. */
  startedAt: number | null;
  endedAt: number | null;
  /** The API's cap for this call (5 minutes by default). */
  maxSeconds: number;
  cards: Card[];
  errorKind: CallErrorKind | null;
  /** The call ended while the page was hidden, or just after it came back (the power button, another app): the note
      says so and how to call again. Android Chrome drops a call soon after the screen goes off (phone test 12 Dec). */
  endedHidden: boolean;
}

const ICE_WAIT_MS = 3000;          // the offer goes out once ICE gathering is complete, or after this long
// /v1/call/start waits on OpenAI for up to 15 s (services/api/lib/webcall.mjs START_TIMEOUT_MS). The page waits longer
// (review 148 #1): when the page gave up at the same 15 s, a slow answer left a call at OpenAI that greeted nobody and
// held a slot until the API's abandoned-page timer ended it (the page had no callId to end it with).
const START_TIMEOUT_MS = 20000;
const CONNECT_TIMEOUT_MS = 15000;  // the answer is set, but no audio by then: give up
const POLL_MS = 2000;
const METER_MS = 120;
const SPEAKING_RMS = 0.02;
const QUIET_MS = 450;              // "Speaking" holds this long after the last loud frame, so it does not flicker between words
const DEFAULT_MAX_S = 300;
const GRACE_S = 15;                // no word from the API this long past the cap: end it here too
const DISCONNECT_GRACE_MS = 5000;  // 'disconnected' often heals by itself; still down after this long, the call is over
const BACK_GRACE_MS = 10000;       // an end seen this soon after the page came back happened while it was hidden

export function browserSupportsCall(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof RTCPeerConnection !== 'undefined' &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

function stopTracks(stream: MediaStream | null) {
  for (const t of stream?.getTracks() ?? []) { try { t.stop(); } catch { /* already stopped */ } }
}

/** Resolves when ICE gathering is complete, or after `ms`: the answer does not need every candidate. */
function iceGathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { window.clearTimeout(timer); pc.removeEventListener('icegatheringstatechange', check); resolve(); };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    const timer = window.setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

const sameCards = (a: Card[], b: Card[]) => a.length === b.length && a.every((c, i) => c.id === b[i]?.id);

/** One voice call. */
export class CallSession {
  state: CallState = { status: 'idle', callId: null, muted: false, startedAt: null, endedAt: null, maxSeconds: DEFAULT_MAX_S, cards: [], errorKind: null, endedHidden: false };
  onChange: () => void = () => {};

  private apiBase = '';
  private pc: RTCPeerConnection | null = null;
  private mic: MediaStream | null = null;
  private audio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private meter = 0;
  private lastLoud = 0;
  private poll = 0;
  private polling = false;
  private connectTimer = 0;
  private dropTimer = 0;
  private screenLock: WakeLockSentinel | null = null;
  /** When the page was last hidden and last shown again during this call (0: not since the call started). */
  private hiddenAt = 0;
  private shownAt = 0;
  private starting = false;
  /** Bumped by end()/dispose(); a start whose id is stale drops whatever it was about to do. */
  private startId = 0;

  get active(): boolean {
    const s = this.state.status;
    return s === 'permission' || s === 'connecting' || s === 'live' || s === 'speaking';
  }

  private set(patch: Partial<CallState>) {
    Object.assign(this.state, patch);
    this.onChange();
  }

  /** Every await below is followed by this check: the panel may have closed, or the page gone, meanwhile. */
  private live(id: number): boolean {
    return id === this.startId;
  }

  async start(apiBase: string, locale: string, page: string): Promise<void> {
    if (this.starting || this.active) return;
    const id = ++this.startId;
    this.starting = true;
    this.apiBase = apiBase;
    this.hiddenAt = 0;
    this.shownAt = 0;
    this.set({ status: 'permission', errorKind: null, cards: [], startedAt: null, endedAt: null, muted: false, callId: null, maxSeconds: DEFAULT_MAX_S, endedHidden: false });

    try {
      if (!browserSupportsCall()) { this.finish('error', 'unsupported'); return; }

      // The microphone first, so a refusal costs nothing on the API.
      let mic: MediaStream;
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch {
        if (this.live(id)) this.finish('error', 'mic');
        return;
      }
      if (!this.live(id)) { stopTracks(mic); return; }
      this.mic = mic;
      const track = mic.getAudioTracks()[0];
      if (!track) { this.finish('error', 'mic'); return; }
      this.set({ status: 'connecting' });

      const pc = new RTCPeerConnection();
      this.pc = pc;
      // Audio both ways and nothing else: no data channel, so the browser can send the model no events (design §2).
      pc.addTransceiver(track, { direction: 'sendrecv', streams: [mic] });
      pc.ontrack = (e) => { if (this.pc === pc) this.play(e.streams[0] ?? new MediaStream([e.track])); };
      pc.onconnectionstatechange = () => { if (this.pc === pc) this.onConnection(pc.connectionState); };

      await pc.setLocalDescription(await pc.createOffer());
      await iceGathered(pc, ICE_WAIT_MS);
      if (!this.live(id) || this.pc !== pc) return;          // ended meanwhile: end() has taken it down
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error('no offer');

      let res: CallStartResponse;
      try {
        res = await postJson<CallStartResponse>(apiBase, '/v1/call/start', { sdp, locale, page, attr: visitorAttr() }, START_TIMEOUT_MS);
      } catch (err) {
        // 503: calls are off, the day's minutes are used up or three calls are live. Anything else: it failed.
        if (this.live(id)) this.finish('error', statusOf(err) === 503 ? 'busy' : 'failed');
        return;
      }
      const callId = typeof res?.callId === 'string' && res.callId ? res.callId : null;
      // Closed or navigated away while the API was connecting: the call exists at OpenAI, so hang it up.
      if (!this.live(id) || this.pc !== pc) { if (callId) postKeepalive(apiBase, '/v1/call/end', { callId }); return; }
      this.state.callId = callId;
      if (!callId || typeof res.sdp !== 'string' || !res.sdp) throw new Error('bad answer');
      const max = Number(res.maxSeconds);
      this.state.maxSeconds = Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_S;

      await pc.setRemoteDescription({ type: 'answer', sdp: res.sdp });
      if (!this.live(id) || this.pc !== pc) return;
      this.startPolling();
      this.connectTimer = window.setTimeout(() => {
        this.connectTimer = 0;
        if (this.pc === pc && this.state.status === 'connecting') this.finish('error', 'failed');
      }, CONNECT_TIMEOUT_MS);
      if (pc.connectionState === 'connected') this.onConnection('connected');
    } catch {
      if (this.live(id)) this.finish('error', 'failed');
    } finally {
      if (this.live(id)) this.starting = false;
    }
  }

  /** Ends a live call and cancels one that is still starting. Safe to call when nothing is running. */
  end(): void {
    this.startId++;
    this.starting = false;
    if (this.active) this.finish('ended', null, true, true);
    else this.teardown();
  }

  toggleMute(): void {
    const track = this.mic?.getAudioTracks()[0];
    if (!track || !this.active) return;
    const muted = !this.state.muted;
    track.enabled = !muted;
    this.set({ muted });
  }

  /** The page is going away for good: end the call and leave nothing running. */
  dispose(): void {
    this.end();
  }

  private onConnection(state: RTCPeerConnectionState) {
    if (!this.active) return;
    if (state === 'connected') {
      if (this.connectTimer) { window.clearTimeout(this.connectTimer); this.connectTimer = 0; }
      if (this.dropTimer) { window.clearTimeout(this.dropTimer); this.dropTimer = 0; }
      if (this.state.status === 'connecting') this.set({ status: 'live', startedAt: Date.now() });
      // Locked during setup (Codex 153 r1 C5): the listener below was not there to see it go hidden.
      if (document.visibilityState === 'hidden' && !this.hiddenAt) this.hiddenAt = Date.now();
      void this.holdScreen();
      document.addEventListener('visibilitychange', this.onVisibility);
    } else if (state === 'disconnected') {
      // A short drop (a Wi-Fi blip) often comes back by itself; one that lasts DISCONNECT_GRACE_MS ends the call, so the
      // API is told and the call does not run on at OpenAI until the 5:00 cap.
      if (!this.dropTimer) {
        this.dropTimer = window.setTimeout(() => {
          this.dropTimer = 0;
          if (this.active && this.pc && this.pc.connectionState !== 'connected') this.lost();
        }, DISCONNECT_GRACE_MS);
      }
    } else if (state === 'failed' || state === 'closed') {
      this.lost();
    }
  }

  /** The audio path is gone (the network changed, or the far end dropped it). */
  private lost() {
    // A call that ran has ended; one that never connected failed.
    if (this.state.startedAt) this.finish('ended');
    else this.finish('error', 'failed');
  }

  /** `tellApi` false: the API itself said the call is over, so it needs no /v1/call/end. `byVisitor`: End (or the panel
      closed), so never "while the screen was off". */
  private finish(status: 'ended' | 'error', errorKind: CallErrorKind | null = null, tellApi = true, byVisitor = false) {
    const callId = this.state.callId;
    const hidden = document.visibilityState === 'hidden' || (this.hiddenAt > 0 && Date.now() - this.shownAt < BACK_GRACE_MS);
    this.teardown();
    // At once, so billing stops: OpenAI can take many seconds to notice a closed peer connection.
    if (tellApi && callId) postKeepalive(this.apiBase, '/v1/call/end', { callId });
    this.set({ status, errorKind, endedAt: Date.now(), muted: false, endedHidden: status === 'ended' && !byVisitor && hidden });
  }

  private teardown() {
    this.stopPolling();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.releaseScreen();
    this.stopMeter();
    if (this.connectTimer) { window.clearTimeout(this.connectTimer); this.connectTimer = 0; }
    if (this.dropTimer) { window.clearTimeout(this.dropTimer); this.dropTimer = 0; }
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try { pc.close(); } catch { /* already closed */ }
    }
    stopTracks(this.mic);
    this.mic = null;
    if (this.audio) {
      try { this.audio.pause(); } catch { /* ignore */ }
      this.audio.srcObject = null;
      this.audio = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  /**
   * Keeps the screen on while the call runs. Phone test 12 Dec (Android, Chrome 159): with the screen off the call
   * dropped within 15-80 s, and phones turn the screen off after 30-60 s without a touch, so a visitor who only talks
   * would lose the call. Refused or unsupported (battery saver, an old browser): the call goes on as before. The
   * browser lets go of the lock whenever the page is hidden; onVisibility takes it again when the page is back.
   */
  private async holdScreen() {
    // A lock the browser let go of on hide, whose 'release' event has not run yet (a very fast hide and show): no lock.
    if (this.screenLock?.released) this.screenLock = null;
    if (!this.active || this.screenLock || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!this.active || this.screenLock) { void lock.release().catch(() => {}); return; }
      this.screenLock = lock;
      lock.addEventListener('release', () => { if (this.screenLock === lock) this.screenLock = null; });
    } catch {
      /* not allowed right now: the call goes on */
    }
  }

  private releaseScreen() {
    const lock = this.screenLock;
    this.screenLock = null;
    if (lock && !lock.released) void lock.release().catch(() => {});
  }

  private readonly onVisibility = () => {
    if (document.visibilityState === 'visible') {
      this.shownAt = Date.now();
      void this.holdScreen();
    } else {
      this.hiddenAt = Date.now();
    }
  };

  /** The assistant's voice. The element is not in the page, so an in-site page swap does not stop it. */
  private play(stream: MediaStream) {
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.autoplay = true;
    }
    if (this.audio.srcObject === stream) return;
    this.audio.srcObject = stream;
    void this.audio.play().catch(() => {});
    this.watch(stream);
  }

  /** "Speaking" while the assistant's audio is loud enough (an AnalyserNode on the remote stream), else "Listening". */
  private watch(stream: MediaStream) {
    this.stopMeter();
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    try {
      const ctx = this.audioCtx ?? (this.audioCtx = new Ctx());
      void ctx.resume().catch(() => {});
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      // Into the analyser only: the <audio> element plays the voice.
      ctx.createMediaStreamSource(stream).connect(analyser);
      const frame = new Float32Array(analyser.fftSize);   // allocated once, refilled every tick
      this.meter = window.setInterval(() => {
        const s = this.state.status;
        if (s !== 'live' && s !== 'speaking') return;
        analyser.getFloatTimeDomainData(frame);
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        const now = Date.now();
        if (Math.sqrt(sum / frame.length) > SPEAKING_RMS) this.lastLoud = now;
        const next: CallStatus = now - this.lastLoud < QUIET_MS ? 'speaking' : 'live';
        if (next !== s) this.set({ status: next });
      }, METER_MS);
    } catch { /* no meter: the status stays "Listening" */ }
  }

  private stopMeter() {
    if (this.meter) { window.clearInterval(this.meter); this.meter = 0; }
    this.lastLoud = 0;
  }

  private startPolling() {
    this.stopPolling();
    const tick = async () => {
      const id = this.state.callId;
      if (!id || !this.active || this.polling) return;
      // No word from the API well past the cap (its hang-up was missed): end it here too.
      if (this.state.startedAt && Date.now() - this.state.startedAt > (this.state.maxSeconds + GRACE_S) * 1000) {
        this.finish('ended');
        return;
      }
      this.polling = true;
      try {
        const ctx = await getJson<CallContextResponse>(this.apiBase, `/v1/call/${encodeURIComponent(id)}/context`, 5000);
        if (id !== this.state.callId || !this.active) return;
        // The API hung up (the 5-minute cap, a tool asked for it, or it saw tampering): the peer connection never knows.
        const cards = Array.isArray(ctx?.listings)
          ? ctx.listings.filter((c) => !!c && typeof c.id === 'string' && typeof c.slug === 'string')
          : [];
        // The last poll's cards too (Codex 153 r1 C6): what the AI showed last is what the chat keeps.
        if (ctx?.ended === true) { if (ctx.listings !== undefined) this.state.cards = cards; this.finish('ended', null, false); return; }
        if (!sameCards(cards, this.state.cards)) this.set({ cards });
      } catch {
        /* the context is a nicety: the call goes on without it */
      } finally {
        this.polling = false;
      }
    };
    this.poll = window.setInterval(() => { void tick(); }, POLL_MS);
    void tick();
  }

  private stopPolling() {
    if (this.poll) { window.clearInterval(this.poll); this.poll = 0; }
  }
}
