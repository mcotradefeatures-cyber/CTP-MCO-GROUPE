import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { User, HistoryEntry, SubscriptionConfig } from '../types';
import { ADMIN_PHONE, buildTelUri, buildUssdCode, formatPhoneDisplay } from '../utils/phone';

interface DashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  token: string | null;
  history: HistoryEntry[];
  onLoadEntry: (entry: HistoryEntry) => void;
  onLogout: () => void;
  onPay: () => void;
  onOpenAdmin: () => void;
  theme: 'color' | 'day' | 'night';
  currentSubPrice: number;
  subConfig?: SubscriptionConfig;
  companyName: string;
}

const DashboardModal: React.FC<DashboardModalProps> = ({
  isOpen,
  onClose,
  user,
  token,
  history,
  onLoadEntry,
  onLogout,
  onOpenAdmin,
  theme,
  currentSubPrice,
  subConfig,
  companyName
}) => {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [paymentStep, setPaymentStep] = useState<'idle' | 'method' | 'instructions'>('idle');
  const [paymentMessage, setPaymentMessage] = useState('');
  const [paymentError, setPaymentError] = useState('');

  const mvolaMerchant = subConfig?.mvolaMerchant || '0347685594';
  const mvolaTemplate = subConfig?.mvolaUssdTemplate || '#111*1*2*{merchant}*{amount}*1#';

  const mvolaTelUri = buildTelUri(buildUssdCode(mvolaTemplate, mvolaMerchant, currentSubPrice));

  const handleDialPayment = () => {
    setPaymentError('');
    setPaymentMessage(
      `Paiement MVola lancé depuis votre numéro (${formatPhoneDisplay(user.phone_number)}). Votre abonnement sera activé après réception du SMS.`
    );
    setPaymentStep('instructions');

    if (token) {
      fetch('/api/payment/initiate', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          operator: 'mvola',
          plan: user.subscription_plan === 'yearly' ? 'yearly' : 'monthly'
        })
      }).catch(() => {});
    }
  };

  const historyByDate = useMemo(() => {
    const grouped: Record<string, HistoryEntry[]> = {};
    history.forEach((entry) => {
      if (!grouped[entry.date]) grouped[entry.date] = [];
      grouped[entry.date].push(entry);
    });
    return grouped;
  }, [history]);

  if (!isOpen) return null;

  const isAdmin = user.role === 'admin' && user.phone_number === ADMIN_PHONE;
  const isUnlimited = isAdmin || user.subscription_plan === 'unlimited';
  const subEndMs = user.subscription_end_at ? new Date(user.subscription_end_at).getTime() : 0;
  const subStartMs = user.subscription_start_at
    ? new Date(user.subscription_start_at).getTime()
    : subEndMs - 30 * 24 * 60 * 60 * 1000;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const subEndDate = new Date(subEndMs);
  subEndDate.setHours(23, 59, 59, 999);
  const subStartDate = new Date(subStartMs);
  subStartDate.setHours(0, 0, 0, 0);

  const daysInMonth = (y: number, m: number) => new Date(y, m + 1, 0).getDate();
  const firstDayOfMonth = (y: number, m: number) => new Date(y, m, 1).getDay();

  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const totalDays = daysInMonth(year, month);
  const startDay = firstDayOfMonth(year, month);

  const calendarDays: (number | null)[] = [];
  for (let i = 0; i < startDay; i++) calendarDays.push(null);
  for (let i = 1; i <= totalDays; i++) calendarDays.push(i);

  const formatMonth = (date: Date) =>
    new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' }).format(date);

  const isDayWithHistory = (day: number) => {
    const dateStr = `${day.toString().padStart(2, '0')}/${(month + 1).toString().padStart(2, '0')}/${year}`;
    return !!historyByDate[dateStr];
  };

  const getDayStyle = (day: number) => {
    if (!subEndMs) return '';
    const currentDayDate = new Date(year, month, day);
    if (currentDayDate >= subStartDate && currentDayDate < today) {
      return 'bg-gray-500/10 text-gray-400';
    } else if (currentDayDate >= today && currentDayDate <= subEndDate) {
      return 'bg-blue-500/10 text-blue-400';
    }
    return '';
  };

  const bgClass = theme === 'night' ? 'bg-[#1a1a1a] text-white' : 'bg-white text-black';
  const cardClass = theme === 'night' ? 'bg-white/5 border-white/10' : 'bg-gray-50 border-gray-200';
  const borderClass = theme === 'night' ? 'border-white/10' : 'border-black/10';

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto">
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className={`w-full max-w-2xl rounded-3xl p-6 shadow-2xl border ${bgClass} ${borderClass} my-auto`}
      >
        <div className="flex justify-between items-center mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-blue-500 flex items-center justify-center text-white font-black text-lg">
              {(user.company_name || 'M')[0].toUpperCase()}
            </div>
            <div>
              <h2 className="text-lg font-black uppercase tracking-tight leading-none">
                {user.company_name || companyName || 'Mon Compte'}
              </h2>
              <p className="text-[10px] font-bold opacity-50 mt-0.5">
                {formatPhoneDisplay(user.phone_number)} • {isAdmin ? 'Administrateur' : 'Compte Mobile'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                onClick={() => {
                  onClose();
                  onOpenAdmin();
                }}
                className="px-3 py-1.5 rounded-full bg-purple-500/15 text-purple-500 text-[10px] font-black uppercase tracking-wider hover:bg-purple-500/25 transition-colors"
              >
                Admin
              </button>
            )}
            <button
              onClick={onClose}
              className="w-8 h-8 rounded-full flex items-center justify-center bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white transition-colors"
            >
              <i className="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* LEFT COLUMN: SUBSCRIPTION & ACCOUNT */}
          <div className="space-y-4">
            <div className={`p-4 rounded-2xl border ${cardClass}`}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-1">
                    Numéro connecté
                  </div>
                  <div className="text-[11px] font-bold opacity-70">
                    {formatPhoneDisplay(user.phone_number)} ({user.phone_number})
                  </div>
                </div>
              </div>
            </div>

            <div className={`p-5 rounded-2xl border ${cardClass} relative overflow-hidden min-h-[175px]`}>
              <AnimatePresence mode="wait">
                {paymentStep === 'idle' && (
                  <motion.div
                    key="idle"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    className="flex flex-col h-full"
                  >
                    <div className="flex justify-between items-center mb-3">
                      <h3 className="text-[10px] font-black uppercase tracking-widest opacity-40">
                        Abonnement ({user.subscription_plan})
                      </h3>
                      {!isUnlimited && (
                        <button
                          onClick={() => setPaymentStep('method')}
                          className="px-3 py-1 rounded-lg bg-[#006935]/15 text-[#006935] font-black text-[9px] uppercase tracking-wider hover:bg-[#006935]/25"
                        >
                          Payer MVola
                        </button>
                      )}
                    </div>

                    {isUnlimited ? (
                      <div className="space-y-2">
                        <div className="text-2xl font-black text-purple-500">ILLIMITÉ</div>
                        <div className="text-[10px] font-bold opacity-60">
                          Accès complet sans expiration.
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="flex justify-between items-end">
                          <div>
                            <div className="text-[9px] font-bold uppercase opacity-50 mb-1">Temps restant</div>
                            <div className="text-2xl font-black leading-none">
                              {subEndMs > Date.now()
                                ? Math.ceil((subEndMs - Date.now()) / (1000 * 60 * 60 * 24))
                                : 0}{' '}
                              <span className="text-xs">Jours</span>
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[9px] font-bold uppercase opacity-50 mb-1">Date limite</div>
                            <div className="text-[11px] font-black">
                              {subEndMs ? new Date(subEndMs).toLocaleDateString('fr-FR') : 'Non activé'}
                            </div>
                          </div>
                        </div>

                        <div className="w-full h-2 bg-black/10 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-green-500 transition-all duration-1000"
                            style={{
                              width: `${
                                subEndMs
                                  ? Math.max(
                                      0,
                                      Math.min(100, ((subEndMs - Date.now()) / (30 * 24 * 60 * 60 * 1000)) * 100)
                                    )
                                  : 0
                              }%`
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </motion.div>
                )}

                {paymentStep === 'method' && (
                  <motion.div
                    key="method"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    className="space-y-3"
                  >
                    <div className="flex justify-between items-center">
                      <button
                        onClick={() => setPaymentStep('idle')}
                        className="text-[10px] font-black uppercase opacity-50 hover:opacity-100"
                      >
                        <i className="fa-solid fa-arrow-left mr-1"></i> Retour
                      </button>
                      <span className="text-[10px] font-black uppercase opacity-40">
                        Montant : {currentSubPrice.toLocaleString()} Ar
                      </span>
                    </div>

                    <div className="text-[10px] font-bold opacity-70">
                      Paiement rattaché uniquement à votre numéro :{' '}
                      <span className="text-blue-500">{formatPhoneDisplay(user.phone_number)}</span>
                    </div>

                    <div className="pt-1">
                      <a
                        href={mvolaTelUri}
                        onClick={handleDialPayment}
                        className="block w-full text-center p-3 rounded-xl border bg-[#ffdd00] text-[#006935] border-[#006935] text-xs font-black active:scale-95 transition-transform"
                      >
                        MVola
                      </a>
                    </div>
                    {paymentError && <div className="text-[10px] text-red-500 font-bold">{paymentError}</div>}
                  </motion.div>
                )}

                {paymentStep === 'instructions' && (
                  <motion.div
                    key="instructions"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="space-y-3"
                  >
                    <div className="text-[11px] font-bold leading-relaxed text-green-600">
                      {paymentMessage}
                    </div>
                    <button
                      onClick={() => setPaymentStep('idle')}
                      className="text-[10px] font-black uppercase underline opacity-60"
                    >
                      Fermer
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <button
              onClick={onLogout}
              className="text-[9px] font-black uppercase tracking-[0.2em] opacity-40 hover:opacity-100 transition-opacity flex items-center gap-2 mt-2"
            >
              <i className="fa-solid fa-power-off text-[8px]"></i>
              Déconnexion Session
            </button>
          </div>

          {/* RIGHT COLUMN: CALENDAR & HISTORY */}
          <div className="space-y-6">
            <div className={`p-5 rounded-2xl border ${cardClass} relative overflow-hidden min-h-[340px]`}>
              <AnimatePresence mode="wait">
                {!selectedDate ? (
                  <motion.div
                    key="calendar"
                    initial={{ opacity: 0, x: 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -20 }}
                    className="h-full"
                  >
                    <div className="flex justify-between items-center mb-4">
                      <h3 className="text-[10px] font-black uppercase tracking-widest opacity-40">
                        Calendrier d&apos;activité
                      </h3>
                      <div className="flex gap-2">
                        <button onClick={() => setCurrentMonth(new Date(year, month - 1))} className="p-1 opacity-50 hover:opacity-100">
                          <i className="fa-solid fa-chevron-left text-xs"></i>
                        </button>
                        <button onClick={() => setCurrentMonth(new Date(year, month + 1))} className="p-1 opacity-50 hover:opacity-100">
                          <i className="fa-solid fa-chevron-right text-xs"></i>
                        </button>
                      </div>
                    </div>

                    <div className="text-center text-xs font-black uppercase mb-4 tracking-tighter">
                      {formatMonth(currentMonth)}
                    </div>

                    <div className="grid grid-cols-7 gap-1 text-center mb-2">
                      {['D', 'L', 'M1', 'M2', 'J', 'V', 'S'].map((d, i) => (
                        <div key={`${d}-${i}`} className="text-[8px] font-black opacity-30">
                          {d.replace(/\d/, '')}
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-7 gap-1">
                      {calendarDays.map((day, idx) => {
                        if (day === null) return <div key={`empty-${idx}`} />;
                        const hasHistory = isDayWithHistory(day);
                        const dateStr = `${day.toString().padStart(2, '0')}/${(month + 1).toString().padStart(2, '0')}/${year}`;
                        const dayStyle = getDayStyle(day);

                        return (
                          <button
                            key={day}
                            onClick={() => hasHistory && setSelectedDate(dateStr)}
                            className={`aspect-square rounded-lg flex flex-col items-center justify-center relative transition-all ${
                              hasHistory && !dayStyle
                                ? 'bg-green-500/10 text-green-600 hover:bg-green-500/20'
                                : !hasHistory && !dayStyle
                                  ? 'opacity-40 cursor-default'
                                  : ''
                            } ${dayStyle} ${hasHistory ? 'ring-1 ring-green-500/50 hover:opacity-80' : ''}`}
                          >
                            <span className="text-[10px] font-black">{day}</span>
                            {hasHistory && <div className="w-1 h-1 bg-green-500 rounded-full absolute bottom-1" />}
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="history"
                    initial={{ x: '-100%' }}
                    animate={{ x: 0 }}
                    exit={{ x: '-100%' }}
                    transition={{ type: 'spring', damping: 25, stiffness: 200 }}
                    className={`absolute inset-0 p-5 ${bgClass} z-10 flex flex-col`}
                  >
                    <div className="flex justify-between items-center mb-4">
                      <button
                        onClick={() => setSelectedDate(null)}
                        className="text-[10px] font-black uppercase tracking-widest opacity-40 hover:opacity-100 flex items-center gap-2"
                      >
                        <i className="fa-solid fa-arrow-left text-[8px]"></i>
                        Retour
                      </button>
                      <h3 className="text-[10px] font-black uppercase tracking-widest opacity-40">
                        Calculs du {selectedDate}
                      </h3>
                    </div>

                    <div className="flex-1 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                      {historyByDate[selectedDate]?.map((entry) => (
                        <button
                          key={entry.id}
                          onClick={() => {
                            onLoadEntry(entry);
                            onClose();
                          }}
                          className={`w-full p-3 rounded-xl border text-left transition-all active:scale-[0.98] ${
                            theme === 'night'
                              ? 'bg-white/5 border-white/10 hover:bg-white/10'
                              : 'bg-white border-gray-100 hover:border-blue-200'
                          }`}
                        >
                          <div className="text-[10px] font-black uppercase truncate mb-1">{entry.title}</div>
                          <div className="flex justify-between items-center">
                            <span className="text-xs font-black text-blue-500">{entry.total.toLocaleString()} Ar</span>
                            <span className="text-[8px] font-bold opacity-40">{entry.time}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
};

export default DashboardModal;
