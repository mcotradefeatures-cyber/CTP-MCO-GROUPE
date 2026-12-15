import React, { useState, useEffect } from 'react';
import { User } from '../types';
import { formatPhoneDisplay, isAdminPhone, normalizePhoneNumber } from '../utils/phone';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (token: string, user: User) => void;
  theme: 'color' | 'day' | 'night';
}

const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, onSuccess, theme }) => {
  const [step, setStep] = useState<'phone' | 'otp'>('phone');
  const [phoneInput, setPhoneInput] = useState('');
  const [isExistingUser, setIsExistingUser] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [normalizedPhone, setNormalizedPhone] = useState('');
  const [devPreviewCode, setDevPreviewCode] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [expiresIn, setExpiresIn] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const liveNormalized = normalizePhoneNumber(phoneInput);
  const isAdmin = isAdminPhone(phoneInput);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  useEffect(() => {
    if (expiresIn <= 0) return;
    const t = setInterval(() => setExpiresIn((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [expiresIn]);

  useEffect(() => {
    if (!isOpen) return;
    if (!liveNormalized) {
      setIsExistingUser(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/auth/check-phone?phoneNumber=${encodeURIComponent(liveNormalized)}`
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) {
          setIsExistingUser(Boolean(data.exists));
        }
      } catch {
        // ignore lookup failure
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, liveNormalized]);

  if (!isOpen) return null;

  const isNight = theme === 'night';
  const modeLabel = isExistingUser ? 'Connexion' : 'Inscription';

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError('');

    const normalized = normalizePhoneNumber(phoneInput);
    if (!normalized) {
      setError('Numéro invalide.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: normalized })
      });

      const result = await response.json();
      if (!response.ok) {
        if (result.cooldownRemaining) setCooldown(result.cooldownRemaining);
        throw new Error(result.error || "Erreur lors de l'envoi du code");
      }

      setNormalizedPhone(result.phoneNumber);
      setCooldown(result.cooldownSeconds || 60);
      setExpiresIn(result.expiresInSeconds || 300);
      setDevPreviewCode(result.devPreviewCode || null);
      setOtpCode('');
      setStep('otp');
    } catch (err: any) {
      setError(err.message || "Erreur lors de l'envoi");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanCode = otpCode.replace(/\D/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      setError('Code à 6 chiffres requis.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          phoneNumber: normalizedPhone,
          code: cleanCode,
          subscriptionPlan: isAdmin ? 'unlimited' : 'monthly'
        })
      });

      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Code invalide ou expiré');
      }

      setStep('phone');
      setOtpCode('');
      setDevPreviewCode(null);
      onSuccess(result.token, result.user);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Erreur lors de la vérification');
    } finally {
      setLoading(false);
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/45 backdrop-blur-md">
      <div
        className={`ctp-font relative w-full max-w-sm rounded-3xl px-7 py-8 shadow-2xl transition-colors duration-300 ${
          isNight ? 'bg-[#1a1a1a] text-white' : 'bg-white text-[#1976d2]'
        }`}
      >
        {/* Bouton fermer discret */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer"
          className={`absolute top-5 right-5 w-7 h-7 flex items-center justify-center rounded-full transition-opacity opacity-45 hover:opacity-100 ${
            isNight ? 'text-white' : 'text-[#1976d2]'
          }`}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        {/* Libellé dynamique Inscription / Connexion au-dessus */}
        <div className="mb-5 pr-8">
          <span
            className={`text-sm font-normal uppercase tracking-[0.22em] ${
              isNight ? 'text-white/85' : 'text-[#1976d2]'
            }`}
          >
            {modeLabel}
          </span>
        </div>

        {error && (
          <div
            className={`mb-4 px-3 py-2 text-[11px] font-normal tracking-wide rounded-xl ${
              isNight ? 'bg-red-500/10 text-red-400' : 'bg-red-500/5 text-red-600'
            }`}
          >
            {error}
          </div>
        )}

        {step === 'phone' ? (
          <form onSubmit={handleSendOtp}>
            <div className="flex items-center bg-transparent py-1">
              <input
                type="tel"
                value={phoneInput}
                onChange={(e) => {
                  setPhoneInput(e.target.value);
                  if (error) setError('');
                }}
                className={`flex-1 bg-transparent py-1 outline-none text-xl font-normal tracking-[0.16em] tabular-nums ${
                  isNight
                    ? 'text-white placeholder:text-white/35'
                    : 'text-[#1976d2] placeholder:text-[#1976d2]/35'
                }`}
                placeholder="034 00 000 00"
                autoFocus
                required
              />

              <button
                type="submit"
                disabled={loading || !liveNormalized}
                aria-label="Envoyer le code"
                className={`ml-3 w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-all active:scale-90 ${
                  loading || !liveNormalized
                    ? isNight
                      ? 'text-white/20 cursor-not-allowed'
                      : 'text-[#1976d2]/25 cursor-not-allowed'
                    : isNight
                      ? 'text-white hover:bg-white/10'
                      : 'text-[#1976d2] hover:bg-[#1976d2]/10'
                }`}
              >
                {loading ? (
                  <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                    <circle
                      cx="12"
                      cy="12"
                      r="9"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeDasharray="42"
                      strokeDashoffset="14"
                    />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M22 2L11 13" />
                    <path d="M22 2L15 22L11 13L2 9L22 2Z" />
                  </svg>
                )}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="space-y-4">
            <div
              className={`text-xs font-normal tracking-[0.12em] ${
                isNight ? 'text-white/60' : 'text-[#1976d2]/75'
              }`}
            >
              <span>{formatPhoneDisplay(normalizedPhone)}</span>
              <span className="mx-2 opacity-40">&bull;</span>
              <span className="opacity-70">{formatTimer(expiresIn)}</span>
            </div>

            {devPreviewCode && (
              <div
                className={`py-2 px-3 rounded-xl text-center ${
                  isNight ? 'bg-white/5 text-white' : 'bg-[#1976d2]/[0.05] text-[#1976d2]'
                }`}
              >
                <div className="text-[9px] font-normal uppercase tracking-[0.2em] opacity-60">
                  Code SMS
                </div>
                <div className="text-sm font-medium tracking-[0.3em] mt-0.5">{devPreviewCode}</div>
              </div>
            )}

            <div className="flex items-center bg-transparent py-1">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otpCode}
                onChange={(e) => {
                  setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError('');
                }}
                className={`flex-1 bg-transparent py-1 outline-none text-xl font-normal tracking-[0.35em] tabular-nums ${
                  isNight
                    ? 'text-white placeholder:text-white/35'
                    : 'text-[#1976d2] placeholder:text-[#1976d2]/35'
                }`}
                placeholder="000000"
                autoFocus
                required
              />

              <button
                type="submit"
                disabled={loading || otpCode.length !== 6}
                aria-label="Valider le code"
                className={`ml-3 w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-all active:scale-90 ${
                  loading || otpCode.length !== 6
                    ? isNight
                      ? 'text-white/20 cursor-not-allowed'
                      : 'text-[#1976d2]/25 cursor-not-allowed'
                    : isNight
                      ? 'text-white hover:bg-white/10'
                      : 'text-[#1976d2] hover:bg-[#1976d2]/10'
                }`}
              >
                {loading ? (
                  <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                    <circle
                      cx="12"
                      cy="12"
                      r="9"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeDasharray="42"
                      strokeDashoffset="14"
                    />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M5 12h14" />
                    <path d="M13 6l6 6-6 6" />
                  </svg>
                )}
              </button>
            </div>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => {
                  setStep('phone');
                  setError('');
                  setDevPreviewCode(null);
                }}
                className={`text-[10px] font-normal uppercase tracking-[0.18em] opacity-55 hover:opacity-100 ${
                  isNight ? 'text-white' : 'text-[#1976d2]'
                }`}
              >
                Modifier
              </button>
              <button
                type="button"
                disabled={cooldown > 0 || loading}
                onClick={() => handleSendOtp()}
                className={`text-[10px] font-normal uppercase tracking-[0.18em] ${
                  cooldown > 0
                    ? 'opacity-35 cursor-not-allowed'
                    : isNight
                      ? 'text-white/85 hover:text-white'
                      : 'text-[#1976d2] hover:underline'
                }`}
              >
                {cooldown > 0 ? `${cooldown}s` : 'Renvoyer'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default AuthModal;
