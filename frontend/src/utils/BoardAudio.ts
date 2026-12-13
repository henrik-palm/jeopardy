import { getAudioContext } from './sounds';

// Plays a clue through the board's unlocked AudioContext when the browser
// refuses to start its native audio element from a host command.
export default class BoardAudio extends EventTarget {
  private readonly context = getAudioContext();
  private readonly abort = new AbortController();
  private loading?: Promise<AudioBuffer>;
  private buffer?: AudioBuffer;
  private source?: AudioBufferSourceNode;
  private position = 0;
  private startedAt = 0;
  private playRequest = 0;
  ended = false;
  readonly playbackRate = 1;

  constructor(private readonly url: string) {
    super();
    this.context.addEventListener('statechange', this.reportContextState);
  }

  get paused() { return !this.source || this.context.state !== 'running'; }
  get duration() { return this.buffer?.duration ?? NaN; }

  get currentTime() {
    if (!this.source) return this.position;
    return Math.min(this.duration, this.position + this.context.currentTime - this.startedAt);
  }

  set currentTime(time: number) {
    const wasPlaying = !!this.source;
    this.stopSource();
    this.position = Math.min(time, this.buffer?.duration ?? Infinity);
    this.ended = false;
    if (wasPlaying) this.startSource(this.buffer!);
    this.dispatchEvent(new Event('seeked'));
  }

  async play() {
    if (this.source || this.abort.signal.aborted) return;
    const request = ++this.playRequest;
    this.loading ??= this.load();
    const buffer = await this.loading;
    if (request !== this.playRequest) return;
    if (this.ended) this.position = 0;
    this.position = Math.min(this.position, buffer.duration);
    this.ended = false;
    this.startSource(buffer);
  }

  pause() {
    this.playRequest++;
    if (!this.source) return;
    this.position = this.currentTime;
    this.stopSource();
    this.dispatchEvent(new Event('pause'));
  }

  dispose() {
    this.context.removeEventListener('statechange', this.reportContextState);
    this.abort.abort();
    this.pause();
  }

  private async load() {
    const response = await fetch(this.url, { signal: this.abort.signal });
    if (!response.ok) throw new Error('Clue audio could not be loaded');
    const buffer = await this.context.decodeAudioData(await response.arrayBuffer());
    this.buffer = buffer;
    this.dispatchEvent(new Event('loadedmetadata'));
    return buffer;
  }

  private startSource(buffer: AudioBuffer) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.onended = () => {
      if (this.source !== source) return;
      source.disconnect();
      this.source = undefined;
      this.position = buffer.duration;
      this.ended = true;
      this.dispatchEvent(new Event('ended'));
    };
    try {
      source.start(0, this.position);
    } catch (error) {
      source.disconnect();
      throw error;
    }
    this.startedAt = this.context.currentTime;
    this.source = source;
    if (!this.paused) this.dispatchEvent(new Event('playing'));
  }

  private stopSource() {
    const source = this.source;
    if (!source) return;
    this.source = undefined;
    source.onended = null;
    source.stop();
    source.disconnect();
  }

  private reportContextState = () => {
    if (this.source) this.dispatchEvent(new Event(this.paused ? 'pause' : 'playing'));
  };
}
