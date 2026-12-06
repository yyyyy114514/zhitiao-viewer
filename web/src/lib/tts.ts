// Web Speech API fallback engine for paragraph-by-paragraph TTS with live highlighting

export interface TtsCallbacks {
  onParagraphChange: (index: number) => void;
  onStateChange: (playing: boolean) => void;
  onEnded: () => void;
}

export class WebSpeechController {
  private paragraphs: string[] = [];
  private index = 0;
  private rate = 1.0;
  private playing = false;
  private cb: TtsCallbacks;

  constructor(cb: TtsCallbacks) {
    this.cb = cb;
  }

  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  load(paragraphs: string[], rate = 1.0) {
    this.stop();
    this.paragraphs = paragraphs.map((p) => p.trim()).filter(Boolean);
    this.index = 0;
    this.rate = rate;
  }

  setRate(rate: number) {
    this.rate = rate;
    if (this.playing) {
      this.speakCurrent();
    }
  }

  play(fromIndex?: number) {
    if (!WebSpeechController.isSupported() || !this.paragraphs.length) return;
    if (typeof fromIndex === 'number') {
      this.index = Math.max(0, Math.min(fromIndex, this.paragraphs.length - 1));
    }
    this.playing = true;
    this.cb.onStateChange(true);
    this.speakCurrent();
  }

  private speakGen = 0;

  pause() {
    this.speakGen++;
    this.playing = false;
    if (WebSpeechController.isSupported()) window.speechSynthesis.cancel();
    this.cb.onStateChange(false);
  }

  stop() {
    this.speakGen++;
    this.playing = false;
    this.index = 0;
    if (WebSpeechController.isSupported()) window.speechSynthesis.cancel();
    this.cb.onStateChange(false);
    this.cb.onParagraphChange(-1);
  }

  next() {
    if (this.index + 1 < this.paragraphs.length) {
      this.index++;
      if (this.playing) this.speakCurrent();
      else this.cb.onParagraphChange(this.index);
    }
  }

  prev() {
    if (this.index > 0) {
      this.index--;
      if (this.playing) this.speakCurrent();
      else this.cb.onParagraphChange(this.index);
    }
  }

  private speakCurrent() {
    if (!WebSpeechController.isSupported()) return;
    const gen = ++this.speakGen;
    window.speechSynthesis.cancel();
    if (this.index >= this.paragraphs.length) {
      this.playing = false;
      this.cb.onStateChange(false);
      this.cb.onParagraphChange(-1);
      this.cb.onEnded();
      return;
    }
    this.cb.onParagraphChange(this.index);
    const u = new SpeechSynthesisUtterance(this.paragraphs[this.index]);
    u.lang = 'zh-CN';
    u.rate = this.rate;
    u.onend = () => {
      if (gen !== this.speakGen || !this.playing) return;
      this.index++;
      this.speakCurrent();
    };
    u.onerror = () => {
      if (gen !== this.speakGen || !this.playing) return;
      this.playing = false;
      this.cb.onStateChange(false);
    };
    window.speechSynthesis.speak(u);
  }
}
