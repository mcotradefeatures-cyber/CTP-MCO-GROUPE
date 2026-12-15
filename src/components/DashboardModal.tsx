import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { User, HistoryEntry } from '../types';
import { ADMIN_PHONE, formatPhoneDisplay } from '../utils/phone';

interface DashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  history: HistoryEntry[];
  onLoadEntry: (entry: HistoryEntry) => void;
  onLogout: () => void;
  onOpenAdmin: () => void;
  theme: 'color' | 'day' | 'night';
  companyName: string;
}

const DashboardModal: React.FC<DashboardModalProps> = ({
  isOpen,
  onClose,
  user,
  history,
  onLoadEntry,
  onLogout,
  onOpenAdmin,
  theme,
  companyName
}) => {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [currentMonth, setCurrentMonth] = useState(new Date());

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
          {/* LEFT COLUMN: ACCOUNT & SESSION */}
          <div className="space-y-4">
            <div className={`p-4 rounded-2xl border ${cardClass}`}>
              <div className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-1">
                Numéro connecté
              </div>
              <div className="text-[11px] font-bold opacity-70">
                {formatPhoneDisplay(user.phone_number)} ({user.phone_number})
              </div>
            </div>

            <div className={`p-5 rounded-2xl border ${cardClass} space-y-2`}>
              <div className="text-[10px] font-black uppercase tracking-widest opacity-40">
                Statut du compte
              </div>
              <div className="text-lg font-black text-green-500">
                {user.is_blacklisted ? 'SUSPENDU' : 'ACTIF'}
              </div>
              <div className="text-[10px] font-bold opacity-60">
                {isAdmin
                  ? 'Compte administrateur principal.'
                  : 'Accès complet et synchronisation temps réel activés.'}
              </div>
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

                        return (
                          <button
                            key={day}
                            onClick={() => hasHistory && setSelectedDate(dateStr)}
                            className={`aspect-square rounded-lg flex flex-col items-center justify-center relative transition-all ${
                              hasHistory
                                ? 'bg-green-500/10 text-green-600 hover:bg-green-500/20 ring-1 ring-green-500/50 hover:opacity-80'
                                : 'opacity-40 cursor-default'
                            }`}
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
