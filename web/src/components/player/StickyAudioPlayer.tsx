import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, X, Headphones, Download, Volume2 } from 'lucide-react';
import type { AudioTrack } from '../../types';
import { WebSpeechController } from '../../lib/tts';

interface Props {
  track: AudioTrack | null;
  onClose: () => void;
  onActiveParagraphChange: (idx: number) => void;
  onReopenTarget?: (t: AudioTrack['target']) => void;
}

const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0];

function fmtTime(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const StickyAudioPlayer: React.FC<Props> = ({ track, onClose, onActiveParagraphChange, onReopenTarget }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsRef = useRef<WebSpeechController | null>(null);

  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [paraIdx, setParaIdx] = useState(0);

  const speed = SPEEDS[speedIdx];

  useEffect(() => {
    ttsRef.current = new WebSpeechController({
      onParagraphChange: (i) => {
        setParaIdx(Math.max(0, i));
        onActiveParagraphChange(i);
      },
      onStateChange: (p) => setPlaying(p),
      onEnded: () => setPlaying(false),
    });
    return () => {
      ttsRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    ttsRef.current?.stop();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlaying(false);
    setCurTime(0);
    setParaIdx(0);
    onActiveParagraphChange(-1);

    if (!track) return;

    if (track.mode === 'mp3' && track.mp3Url) {
      setDuration(track.duration || 0);
      setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.playbackRate = speed;
          audioRef.current.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
        }
      }, 60);
    } else if (track.mode === 'tts' && track.paragraphs?.length) {
      ttsRef.current?.load(track.paragraphs, speed);
      ttsRef.current?.play(0);
    }
  }, [track]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
    ttsRef.current?.setRate(speed);
  }, [speed]);

  if (!track) return null;

  const togglePlay = () => {
    if (track.mode === 'mp3' && audioRef.current) {
      if (playing) {
        audioRef.current.pause();
        setPlaying(false);
      } else {
        audioRef.current.play().then(() => setPlaying(true)).catch(() => {});
      }
    } else if (track.mode === 'tts') {
      if (playing) ttsRef.current?.pause();
      else ttsRef.current?.play(paraIdx);
    }
  };

  const handleClose = () => {
    ttsRef.current?.stop();
    if (audioRef.current) audioRef.current.pause();
    onActiveParagraphChange(-1);
    onClose();
  };

  return (
    <div className="no-print fixed left-2.5 right-2.5 md:left-auto md:right-6 md:w-[440px] bottom-[66px] md:bottom-6 z-[56] bg-[#1F1E1B]/96 backdrop-blur-md text-white rounded-2xl shadow-2xl border border-white/15 p-3 sm:p-3.5">
      {track.mode === 'mp3' && track.mp3Url && (
        <audio
          ref={audioRef}
          src={track.mp3Url}
          // @ts-expect-error referrerPolicy supported on HTMLAudioElement in modern browsers
          referrerPolicy="no-referrer"
          onTimeUpdate={(e) => setCurTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || track.duration || 0)}
          onEnded={() => setPlaying(false)}
        />
      )}

      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-[#C3241E] flex items-center justify-center shrink-0">
          {track.mode === 'mp3' ? <Headphones className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
        </div>

        <div className="flex-1 min-w-0">
          <div
            className="flex items-center gap-1.5 cursor-pointer"
            onClick={() => onReopenTarget && track.target && onReopenTarget(track.target)}
            title="点击回到当前朗读正文"
          >
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/15 text-[#F2D59B] shrink-0">
              {track.mode === 'mp3' ? '原声精读' : '浏览器朗读'}
            </span>
            <p className="text-xs font-medium truncate">{track.title}</p>
          </div>

          {track.mode === 'mp3' ? (
            <div className="flex items-center gap-2 mt-1.5">
              <span className="text-[10px] text-white/60 font-mono">{fmtTime(curTime)}</span>
              <input
                type="range"
                min={0}
                max={duration || 1}
                value={curTime}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  setCurTime(t);
                  if (audioRef.current) audioRef.current.currentTime = t;
                }}
                className="flex-1 h-1 accent-[#D3AF66] cursor-pointer"
              />
              <span className="text-[10px] text-white/60 font-mono">{fmtTime(duration)}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 mt-1 text-[11px] text-white/65">
              <span>第 {paraIdx + 1} / {track.paragraphs?.length || 1} 段</span>
              {!WebSpeechController.isSupported() && <span className="text-amber-300">（当前浏览器不支持语音合成）</span>}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {track.mode === 'tts' && (
            <button onClick={() => ttsRef.current?.prev()} className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer" title="上一段">
              <SkipBack className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={togglePlay}
            className="w-8 h-8 rounded-full bg-white text-[#1F1E1B] flex items-center justify-center hover:bg-[#F2D59B] cursor-pointer transition"
          >
            {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          {track.mode === 'tts' && (
            <button onClick={() => ttsRef.current?.next()} className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer" title="下一段">
              <SkipForward className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
            className="px-1.5 py-1 rounded text-[11px] font-mono bg-white/10 hover:bg-white/20 cursor-pointer"
            title="切换倍速"
          >
            {speed}x
          </button>
          {track.mode === 'mp3' && track.mp3Url && (
            <a
              href={track.mp3Url}
              target="_blank"
              rel="noreferrer"
              download
              className="p-1.5 rounded-lg hover:bg-white/10 text-white/80 hover:text-white"
              title="下载原声 MP3"
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          )}
          <button onClick={handleClose} className="p-1.5 rounded-lg hover:bg-white/10 text-white/60 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
