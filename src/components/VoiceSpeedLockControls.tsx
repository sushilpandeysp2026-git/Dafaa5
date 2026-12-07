import React from 'react';
import { Lock, Unlock } from 'lucide-react';
import {
  VOICE_RATE_MAX,
  VOICE_RATE_MIN,
  formatVoiceRateLabel,
  stepVoiceRate,
  useVoiceLockPreference,
  useVoiceRatePreference,
} from '../utils/voicePreferences';
import {
  resetAndRelockBestVoice,
  updateActiveVoicePlaybackRate,
} from '../utils/voiceAudioPlayer';

interface VoiceSpeedLockControlsProps {
  variant?: 'dark' | 'light';
  showLock?: boolean;
  compact?: boolean;
}

export const VoiceSpeedLockControls: React.FC<VoiceSpeedLockControlsProps> = ({
  variant = 'dark',
  showLock = true,
  compact = false,
}) => {
  const [voiceRate, setVoiceRate] = useVoiceRatePreference();
  const [voiceLocked, setVoiceLocked] = useVoiceLockPreference();

  const isDark = variant === 'dark';

  const handleSpeedChange = (e: React.MouseEvent, direction: 'slower' | 'faster') => {
    e.stopPropagation();
    const next = stepVoiceRate(voiceRate, direction);
    setVoiceRate(next);
    updateActiveVoicePlaybackRate(next);
  };

  const handleResetNormal = (e: React.MouseEvent) => {
    e.stopPropagation();
    setVoiceRate(1.0);
    updateActiveVoicePlaybackRate(1.0);
  };

  const handleToggleLock = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !voiceLocked;
    setVoiceLocked(next);
    if (next) {
      resetAndRelockBestVoice();
    }
  };

  const btnBase = isDark
    ? 'bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 border-slate-700'
    : 'bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-800 border-slate-300';

  const speedPillCls = compact
    ? 'px-1.5 py-0.5 text-[10px]'
    : 'px-2 py-0.5 text-[10.5px]';

  return (
    <div
      className="inline-flex items-center gap-1 flex-wrap"
      data-no-drag="true"
      onClick={e => e.stopPropagation()}
    >
      <div
        className={`inline-flex items-center rounded-md border overflow-hidden ${
          isDark ? 'border-slate-700 bg-slate-900/80' : 'border-slate-300 bg-white'
        }`}
        title="आवाजको गति (ढिलो / छिटो)"
      >
        <button
          type="button"
          onClick={e => handleSpeedChange(e, 'slower')}
          disabled={voiceRate <= VOICE_RATE_MIN + 0.01}
          className={`${speedPillCls} font-bold border-r cursor-pointer transition-colors ${btnBase}`}
          title="आवाज ढिलो बनाउनुहोस्"
          aria-label="ढिलो"
        >
          ढिलो
        </button>
        <button
          type="button"
          onClick={handleResetNormal}
          className={`${speedPillCls} font-mono font-bold cursor-pointer ${
            isDark
              ? 'text-amber-300 hover:bg-slate-800'
              : 'text-indigo-700 hover:bg-slate-50'
          }`}
          title="सामान्य गति (१x) मा फर्काउनुहोस्"
        >
          {formatVoiceRateLabel(voiceRate)}
        </button>
        <button
          type="button"
          onClick={e => handleSpeedChange(e, 'faster')}
          disabled={voiceRate >= VOICE_RATE_MAX - 0.01}
          className={`${speedPillCls} font-bold border-l cursor-pointer transition-colors ${btnBase}`}
          title="आवाज छिटो बनाउनुहोस्"
          aria-label="छिटो"
        >
          छिटो
        </button>
      </div>

      {showLock && (
        <button
          type="button"
          onClick={handleToggleLock}
          className={`inline-flex items-center gap-0.5 ${speedPillCls} rounded-md border font-bold cursor-pointer transition-colors ${
            voiceLocked
              ? isDark
                ? 'bg-amber-900/70 text-amber-200 border-amber-600/60 hover:bg-amber-800/80'
                : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
              : isDark
              ? 'bg-slate-800 text-slate-400 border-slate-700 hover:bg-slate-700'
              : 'bg-slate-100 text-slate-600 border-slate-300 hover:bg-slate-200'
          }`}
          title={
            voiceLocked
              ? 'नेपाली पुरुष आवाज (Sadaltager) लक गरिएको छ — आवाज परिवर्तन हुँदैन'
              : 'आवाज अनलक छ (लक गर्न क्लिक गर्नुहोस्)'
          }
        >
          {voiceLocked ? (
            <Lock className="w-2.5 h-2.5 shrink-0" />
          ) : (
            <Unlock className="w-2.5 h-2.5 shrink-0" />
          )}
          <span>{voiceLocked ? 'लक' : 'अनलक'}</span>
        </button>
      )}
    </div>
  );
};
