import React, { useEffect } from 'react';

export type SplashMode = 'startup' | 'standby';

interface SplashScreenProps {
  mode: SplashMode;
  runKey: number;
  theme: 'color' | 'day' | 'night';
  onFinishStartup: () => void;
  onWakeFromStandby: () => void;
}

const SplashScreen: React.FC<SplashScreenProps> = ({
  mode,
  runKey,
  theme,
  onFinishStartup,
  onWakeFromStandby
}) => {
  useEffect(() => {
    if (mode !== 'startup') return;

    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('ctp:ready'));
      onFinishStartup();
    }, 5000);

    return () => window.clearTimeout(timer);
  }, [mode, runKey, onFinishStartup]);

  useEffect(() => {
    if (mode !== 'standby') return;

    const handleKeyWake = () => {
      onWakeFromStandby();
    };

    window.addEventListener('keydown', handleKeyWake);
    return () => {
      window.removeEventListener('keydown', handleKeyWake);
    };
  }, [mode, onWakeFromStandby]);

  const handleInteraction = () => {
    if (mode === 'standby') {
      onWakeFromStandby();
    }
  };

  const isNight = theme === 'night';
  const strokeColor = isNight ? '#FFFFFF' : '#1976d2';

  return (
    <div
      key={`${mode}-${runKey}`}
      id="ctp-splash-screen"
      role="status"
      aria-label="Chargement de CTP mco - comptage"
      onPointerDown={handleInteraction}
      onClick={handleInteraction}
      className={`fixed inset-0 z-[9999] flex flex-col items-center justify-center p-6 select-none transition-colors duration-300 ${
        isNight ? 'bg-[#1a1a1a] text-white' : 'bg-white text-[#1976d2]'
      } ${mode === 'startup' ? 'is-playing' : 'is-standby cursor-pointer'}`}
    >
      <div className="splash-content flex flex-col items-center justify-center">
        {/* Logo géométrique ultra-fin "CTP" (trait 1.5px) */}
        <div className="splash-logo-wrap w-[clamp(14rem,42vw,28rem)] mb-6">
          <svg
            viewBox="0 0 360 116"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            className="w-full h-auto block overflow-visible"
          >
            {/* Lettre C */}
            <path
              className="ctp-stroke ctp-stroke-c"
              d="M 102 28 C 91 16, 75 10, 58 10 C 29 10, 10 31, 10 58 C 10 85, 29 106, 58 106 C 75 106, 91 100, 102 88"
              stroke={strokeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Lettre T */}
            <path
              className="ctp-stroke ctp-stroke-t"
              d="M 134 12 L 222 12 M 178 12 L 178 105"
              stroke={strokeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Lettre P */}
            <path
              className="ctp-stroke ctp-stroke-p"
              d="M 262 105 L 262 12 L 306 12 C 331 12, 348 25, 348 43 C 348 61, 331 74, 306 74 L 262 74"
              stroke={strokeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        {/* Fine barre de progression */}
        <div
          className={`w-28 h-[1px] rounded-full overflow-hidden mb-5 ${
            isNight ? 'bg-white/15' : 'bg-[#1976d2]/15'
          }`}
        >
          <div
            className={`progress-fill w-full h-full origin-left scale-x-0 ${
              isNight ? 'bg-white/75' : 'bg-[#1976d2]'
            }`}
          />
        </div>

        {/* Sous-mention discrète */}
        <p
          className={`splash-subtitle text-[clamp(0.75rem,1.5vw,0.875rem)] font-normal uppercase tracking-[0.24em] opacity-0 ${
            isNight ? 'text-white/80' : 'text-[#1976d2]/85'
          }`}
        >
          mco &mdash; comptage
        </p>

        {mode === 'standby' && (
          <p
            className={`mt-8 text-[10px] font-normal uppercase tracking-[0.2em] ${
              isNight ? 'text-white/50' : 'text-[#1976d2]/65'
            }`}
          >
            Appuyer pour reprendre
          </p>
        )}
      </div>
    </div>
  );
};

export default SplashScreen;
