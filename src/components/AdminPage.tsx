import React, { useState, useEffect, useCallback } from 'react';
import {
  PaymentSmsLog,
  SubscriptionConfig,
  SubscriptionPlan,
  SubscriptionStatus,
  User
} from '../types';
import { ADMIN_PHONE, formatPhoneDisplay } from '../utils/phone';

interface AdminPageProps {
  token: string;
  currentUser: User;
  onClose: () => void;
  theme: 'color' | 'day' | 'night';
}

type AdminTab = 'users' | 'sms' | 'config';

const STATUS_LABELS: Record<SubscriptionStatus, { label: string; color: string }> = {
  active: { label: 'Actif', color: 'bg-green-500/15 text-green-500' },
  pending_payment: { label: 'En attente', color: 'bg-amber-500/15 text-amber-500' },
  inactive: { label: 'Inactif', color: 'bg-gray-500/15 text-gray-400' },
  expired: { label: 'Expiré', color: 'bg-red-500/15 text-red-500' },
  suspended: { label: 'Suspendu', color: 'bg-rose-500/20 text-rose-500' }
};

const SMS_STATUS_LABELS: Record<PaymentSmsLog['status'], { label: string; color: string }> = {
  activated: { label: 'Activé', color: 'bg-green-500/15 text-green-500' },
  ignored_unregistered: { label: 'Ignoré (non inscrit)', color: 'bg-amber-500/15 text-amber-500' },
  ignored_duplicate_day: { label: 'Ignoré (doublon jour)', color: 'bg-blue-500/15 text-blue-500' },
  ignored_invalid_sms: { label: 'Ignoré (invalide)', color: 'bg-red-500/15 text-red-500' }
};

const AdminPage: React.FC<AdminPageProps> = ({ token, currentUser, onClose, theme }) => {
  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [smsLogs, setSmsLogs] = useState<PaymentSmsLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [customDaysMap, setCustomDaysMap] = useState<Record<string, string>>({});

  // SMS Ingestion state
  const [smsInput, setSmsInput] = useState('');
  const [smsProcessing, setSmsProcessing] = useState(false);
  const [lastSmsResults, setLastSmsResults] = useState<PaymentSmsLog[]>([]);

  // Config state
  const [config, setConfig] = useState<SubscriptionConfig>({
    monthly: 2000,
    yearly: 20000,
    trialDays: 3,
    monthlyDays: 30,
    yearlyDays: 365,
    mvolaMerchant: '0347685594',
    mvolaUssdTemplate: '#111*1*2*{merchant}*{amount}*1#'
  });
  const [savingConfig, setSavingConfig] = useState(false);
  const [now, setNow] = useState(Date.now());

  const isAuthorizedAdmin =
    currentUser.role === 'admin' && currentUser.phone_number === ADMIN_PHONE;

  const fetchUsers = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const response = await fetch(`/api/admin/users?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Erreur chargement utilisateurs');
      setUsers(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [token, search, statusFilter]);

  const fetchSmsLogs = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/sms/logs', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setSmsLogs(data);
      }
    } catch (err) {
      console.error('Erreur chargement logs SMS:', err);
    }
  }, [token]);

  const fetchConfig = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/config', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await response.json();
      if (response.ok && data.prices) {
        setConfig(data.prices);
      }
    } catch (err) {
      console.error('Erreur config:', err);
    }
  }, [token]);

  useEffect(() => {
    if (!isAuthorizedAdmin) return;
    fetchUsers();
    fetchSmsLogs();
    fetchConfig();
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [isAuthorizedAdmin, fetchUsers, fetchSmsLogs, fetchConfig]);

  if (!isAuthorizedAdmin) {
    return (
      <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 p-4">
        <div className="bg-white text-black p-6 rounded-2xl max-w-sm text-center space-y-4">
          <div className="text-red-500 font-black uppercase text-sm">Accès refusé</div>
          <p className="text-xs font-bold opacity-70">
            La console Admin est strictement réservée au numéro 0347685594 authentifié par OTP.
          </p>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-black text-white rounded-xl text-xs font-bold uppercase"
          >
            Fermer
          </button>
        </div>
      </div>
    );
  }

  const updateSubscription = async (
    userId: string,
    payload: {
      subscriptionPlan?: SubscriptionPlan;
      subscriptionStatus?: SubscriptionStatus;
      addDays?: number;
      setDaysFromNow?: number;
      setUnlimited?: boolean;
    }
  ) => {
    try {
      const response = await fetch('/api/admin/users/subscription', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ userId, ...payload })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Erreur mise à jour');
      fetchUsers();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const toggleBlacklist = async (userId: string) => {
    try {
      const response = await fetch('/api/admin/users/toggle-blacklist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ userId })
      });
      if (!response.ok) throw new Error('Erreur blocage');
      fetchUsers();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const deleteUser = async (userId: string) => {
    try {
      const response = await fetch('/api/admin/users/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ userId })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Erreur suppression');
      fetchUsers();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleIngestSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsInput.trim()) return;
    setSmsProcessing(true);
    setError('');
    try {
      const response = await fetch('/api/admin/sms/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ smsText: smsInput })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Erreur ingestion SMS');
      setLastSmsResults(data.results || []);
      setSmsInput('');
      fetchSmsLogs();
      fetchUsers();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSmsProcessing(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setError('');
    try {
      const response = await fetch('/api/admin/update-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          monthlyPrice: config.monthly,
          yearlyPrice: config.yearly,
          trialDays: config.trialDays,
          monthlyDays: config.monthlyDays,
          yearlyDays: config.yearlyDays,
          mvolaMerchant: config.mvolaMerchant,
          mvolaUssdTemplate: config.mvolaUssdTemplate
        })
      });
      if (!response.ok) throw new Error('Erreur sauvegarde configuration');
      fetchConfig();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSavingConfig(false);
    }
  };

  const formatRemaining = (user: User) => {
    if (user.subscription_plan === 'unlimited' || user.role === 'admin') {
      return 'Illimité';
    }
    if (!user.subscription_end_at) return '—';
    const diff = new Date(user.subscription_end_at).getTime() - now;
    if (diff <= 0) return 'Expiré';
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    if (days > 0) return `${days}j ${hours}h`;
    const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    return `${hours}h ${mins}m`;
  };

  const bgClass = theme === 'night' ? 'bg-[#1a1a1a] text-white' : 'bg-white text-black';
  const cardClass =
    theme === 'night' ? 'bg-white/5 border-white/10' : 'bg-gray-50 border-gray-200';
  const borderClass = theme === 'night' ? 'border-white/10' : 'border-black/10';
  const inputClass =
    theme === 'night'
      ? 'bg-[#2a2a2a] border-white/15 text-white'
      : 'bg-white border-gray-200 text-black';

  return (
    <div className={`fixed inset-0 z-[110] flex flex-col ${bgClass}`}>
      <header className={`p-3 px-4 border-b ${borderClass} flex flex-wrap justify-between items-center gap-3 shrink-0`}>
        <div className="flex items-center gap-3">
          <div>
            <h1 className="text-sm font-black uppercase tracking-tight">
              Console Administration MCO
            </h1>
            <p className="text-[10px] font-bold opacity-50">
              Admin exclusif : {formatPhoneDisplay(ADMIN_PHONE)} • Autorité illimitée
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {(
            [
              { id: 'users', label: `Abonnés (${users.length})` },
              { id: 'sms', label: 'Rapprochement SMS' },
              { id: 'config', label: 'Tarifs' }
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all ${
                activeTab === t.id
                  ? 'bg-blue-500 text-white'
                  : `${cardClass} border opacity-70 hover:opacity-100`
              }`}
            >
              {t.label}
            </button>
          ))}

          <button
            onClick={onClose}
            className="ml-2 w-7 h-7 rounded-full flex items-center justify-center bg-red-500 text-white text-xs"
            title="Fermer"
          >
            <i className="fa-solid fa-xmark"></i>
          </button>
        </div>
      </header>

      {error && (
        <div className="mx-4 mt-3 p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs font-bold flex justify-between items-center">
          <span>{error}</span>
          <button onClick={() => setError('')} className="text-xs underline">
            OK
          </button>
        </div>
      )}

      <main className="flex-1 overflow-auto p-4 space-y-4">
        {activeTab === 'users' && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Rechercher par numéro (034...) ou société..."
                className={`flex-1 min-w-[220px] px-3 py-2 rounded-xl border text-xs font-bold outline-none ${inputClass}`}
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold outline-none ${inputClass}`}
              >
                <option value="all">Tous les statuts</option>
                <option value="active">Actifs</option>
                <option value="pending_payment">En attente de paiement</option>
                <option value="expired">Expirés</option>
                <option value="suspended">Suspendus</option>
                <option value="inactive">Inactifs</option>
              </select>
              <button
                onClick={fetchUsers}
                className="px-3 py-2 rounded-xl bg-blue-500 text-white text-xs font-bold uppercase"
              >
                Actualiser
              </button>
            </div>

            {loading ? (
              <div className="text-center py-12 text-xs font-bold opacity-50">
                Chargement de la base admin...
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-black/10 dark:border-white/10">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className={`text-[10px] font-black uppercase opacity-60 border-b ${borderClass}`}>
                      <th className="p-2.5">Numéro Mobile</th>
                      <th className="p-2.5">Société</th>
                      <th className="p-2.5">Offre</th>
                      <th className="p-2.5">Statut</th>
                      <th className="p-2.5">Reste</th>
                      <th className="p-2.5">Actions Admin (Illimitées)</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs">
                    {users.map((u) => {
                      const statusMeta = STATUS_LABELS[u.subscription_status] || STATUS_LABELS.inactive;
                      const isTargetAdmin = u.phone_number === ADMIN_PHONE;

                      return (
                        <tr key={u.id} className={`border-b ${borderClass} hover:bg-black/5 dark:hover:bg-white/5`}>
                          <td className="p-2.5 font-black whitespace-nowrap">
                            <div>{u.phone_number}</div>
                            <div className="text-[10px] font-bold opacity-50">
                              {formatPhoneDisplay(u.phone_number)}
                            </div>
                          </td>
                          <td className="p-2.5 font-bold max-w-[140px] truncate">
                            {u.company_name || '—'}
                            {isTargetAdmin && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-500 text-[9px] uppercase">
                                Admin
                              </span>
                            )}
                          </td>
                          <td className="p-2.5">
                            <select
                              disabled={isTargetAdmin}
                              value={u.subscription_plan}
                              onChange={(e) =>
                                updateSubscription(u.id, {
                                  subscriptionPlan: e.target.value as SubscriptionPlan
                                })
                              }
                              className={`px-2 py-1 rounded-lg border text-[11px] font-bold ${inputClass}`}
                            >
                              <option value="pending">En attente</option>
                              <option value="trial">Essai</option>
                              <option value="monthly">Mensuel</option>
                              <option value="yearly">Annuel</option>
                              <option value="unlimited">Illimité</option>
                            </select>
                          </td>
                          <td className="p-2.5">
                            <select
                              disabled={isTargetAdmin}
                              value={u.subscription_status}
                              onChange={(e) =>
                                updateSubscription(u.id, {
                                  subscriptionStatus: e.target.value as SubscriptionStatus
                                })
                              }
                              className={`px-2 py-1 rounded-lg text-[11px] font-bold outline-none ${statusMeta.color}`}
                            >
                              <option value="active">Actif</option>
                              <option value="pending_payment">En attente</option>
                              <option value="inactive">Inactif</option>
                              <option value="expired">Expiré</option>
                              <option value="suspended">Suspendu</option>
                            </select>
                          </td>
                          <td className="p-2.5 font-black whitespace-nowrap">
                            {formatRemaining(u)}
                          </td>
                          <td className="p-2.5">
                            {isTargetAdmin ? (
                              <span className="text-[10px] font-bold opacity-50 uppercase">
                                Toujours actif
                              </span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1">
                                <button
                                  onClick={() => updateSubscription(u.id, { addDays: 7, subscriptionStatus: 'active' })}
                                  className="px-2 py-1 rounded bg-blue-500/15 text-blue-500 text-[10px] font-bold"
                                >
                                  +7j
                                </button>
                                <button
                                  onClick={() => updateSubscription(u.id, { addDays: 30, subscriptionStatus: 'active', subscriptionPlan: 'monthly' })}
                                  className="px-2 py-1 rounded bg-green-500/15 text-green-500 text-[10px] font-bold"
                                >
                                  +30j
                                </button>
                                <button
                                  onClick={() => updateSubscription(u.id, { addDays: 365, subscriptionStatus: 'active', subscriptionPlan: 'yearly' })}
                                  className="px-2 py-1 rounded bg-emerald-500/15 text-emerald-500 text-[10px] font-bold"
                                >
                                  +1 an
                                </button>
                                <button
                                  onClick={() => updateSubscription(u.id, { setUnlimited: true })}
                                  className="px-2 py-1 rounded bg-purple-500/15 text-purple-500 text-[10px] font-bold"
                                >
                                  Illimité
                                </button>
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    placeholder="Jours"
                                    value={customDaysMap[u.id] || ''}
                                    onChange={(e) =>
                                      setCustomDaysMap((prev) => ({ ...prev, [u.id]: e.target.value }))
                                    }
                                    className={`w-14 px-1.5 py-1 rounded border text-[10px] font-bold ${inputClass}`}
                                  />
                                  <button
                                    onClick={() => {
                                      const d = parseInt(customDaysMap[u.id] || '', 10);
                                      if (!isNaN(d) && d > 0) {
                                        updateSubscription(u.id, { addDays: d, subscriptionStatus: 'active' });
                                        setCustomDaysMap((prev) => ({ ...prev, [u.id]: '' }));
                                      }
                                    }}
                                    className="px-2 py-1 rounded bg-black text-white text-[10px] font-bold"
                                  >
                                    OK
                                  </button>
                                </div>
                                <button
                                  onClick={() => toggleBlacklist(u.id)}
                                  className={`px-2 py-1 rounded text-[10px] font-bold ${
                                    u.is_blacklisted
                                      ? 'bg-green-500 text-white'
                                      : 'bg-amber-500/15 text-amber-600'
                                  }`}
                                >
                                  {u.is_blacklisted ? 'Débloquer' : 'Suspendre'}
                                </button>
                                <button
                                  onClick={() => deleteUser(u.id)}
                                  className="px-2 py-1 rounded bg-red-500/15 text-red-500 text-[10px] font-bold"
                                  title="Supprimer"
                                >
                                  <i className="fa-solid fa-trash"></i>
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'sms' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className={`p-4 rounded-2xl border ${cardClass} space-y-4`}>
              <div className="flex justify-between items-center">
                <div>
                  <h2 className="text-xs font-black uppercase">
                    Ingestion Manuelle des SMS (MVola)
                  </h2>
                  <p className="text-[10px] opacity-60 mt-0.5">
                    Collez un ou plusieurs SMS séparés par une ligne vide ou &quot;---&quot;.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSmsInput(
                      'MVOLA: Vous avez recu 2000 Ar de 0341234567 (Client Test). Ref: MV261213.1001.'
                    )
                  }
                  className="px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-500 text-[10px] font-bold"
                >
                  Exemple SMS
                </button>
              </div>

              <form onSubmit={handleIngestSms} className="space-y-3">
                <textarea
                  rows={6}
                  value={smsInput}
                  onChange={(e) => setSmsInput(e.target.value)}
                  placeholder="Collez ici les SMS reçus MVola..."
                  className={`w-full p-3 rounded-xl border text-xs font-medium outline-none ${inputClass}`}
                  required
                />
                <button
                  type="submit"
                  disabled={smsProcessing || !smsInput.trim()}
                  className="w-full py-3 rounded-xl bg-blue-500 text-white font-black text-xs uppercase tracking-wider disabled:opacity-50"
                >
                  {smsProcessing ? 'Analyse en cours...' : 'Analyser & Activer les abonnements'}
                </button>
              </form>

              {lastSmsResults.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="text-[10px] font-black uppercase opacity-60">
                    Résultat du traitement ({lastSmsResults.length})
                  </div>
                  {lastSmsResults.map((r) => {
                    const meta = SMS_STATUS_LABELS[r.status];
                    return (
                      <div key={r.id} className={`p-3 rounded-xl border ${borderClass} text-xs space-y-1`}>
                        <div className="flex justify-between items-center">
                          <span className="font-black">
                            {r.operator === 'mvola' ? 'MVola' : 'Inconnu'}{' '}
                            • {r.sender_phone || 'N° inconnu'} • {r.amount ? `${r.amount} Ar` : '—'}
                          </span>
                          <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${meta.color}`}>
                            {meta.label}
                          </span>
                        </div>
                        <div className="text-[11px] opacity-70">{r.status_reason}</div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className={`p-3 rounded-xl border ${borderClass} text-[11px] space-y-1 opacity-80`}>
                <div className="font-black uppercase text-[10px]">
                  Passerelle Webhook Automatique (SMS Forwarder)
                </div>
                <div>
                  Endpoint : <code className="font-mono font-bold">POST /api/webhooks/sms</code>
                </div>
                <div>
                  Header requis : <code className="font-mono font-bold">x-webhook-secret</code>{' '}
                  (configuré via <code className="font-mono">SMS_WEBHOOK_SECRET</code>)
                </div>
                <div>
                  Body JSON : <code className="font-mono">{`{ "text": "<contenu du SMS>" }`}</code>
                </div>
              </div>
            </div>

            <div className={`p-4 rounded-2xl border ${cardClass} space-y-3`}>
              <div className="flex justify-between items-center">
                <h2 className="text-xs font-black uppercase">Journal des SMS traités</h2>
                <button
                  onClick={fetchSmsLogs}
                  className="text-[10px] font-bold text-blue-500 uppercase"
                >
                  Rafraîchir
                </button>
              </div>
              <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
                {smsLogs.length === 0 ? (
                  <div className="text-center py-8 text-xs opacity-50">Aucun SMS traité</div>
                ) : (
                  smsLogs.map((log) => {
                    const meta = SMS_STATUS_LABELS[log.status];
                    return (
                      <div key={log.id} className={`p-3 rounded-xl border ${borderClass} text-xs space-y-1`}>
                        <div className="flex justify-between items-center gap-2">
                          <span className="font-black truncate">
                            {log.sender_phone || 'N° non détecté'} •{' '}
                            {log.amount ? `${log.amount.toLocaleString()} Ar` : '—'}
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${meta.color}`}>
                            {meta.label}
                          </span>
                        </div>
                        <div className="text-[10px] opacity-60">
                          {log.operator.toUpperCase()} • {log.source.toUpperCase()} •{' '}
                          {log.validation_date} {log.transaction_ref ? `• Réf: ${log.transaction_ref}` : ''}
                        </div>
                        <div className="text-[11px] font-medium">{log.status_reason}</div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'config' && (
          <form onSubmit={handleSaveConfig} className={`max-w-xl p-5 rounded-2xl border ${cardClass} space-y-4`}>
            <h2 className="text-xs font-black uppercase">Tarifs & Durées des Abonnements</h2>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="text-[10px] font-bold uppercase opacity-60">Prix Mensuel (Ar)</label>
                <input
                  type="number"
                  value={config.monthly}
                  onChange={(e) => setConfig({ ...config, monthly: Number(e.target.value) })}
                  className={`w-full mt-1 p-2.5 rounded-xl border font-bold ${inputClass}`}
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase opacity-60">Prix Annuel (Ar)</label>
                <input
                  type="number"
                  value={config.yearly}
                  onChange={(e) => setConfig({ ...config, yearly: Number(e.target.value) })}
                  className={`w-full mt-1 p-2.5 rounded-xl border font-bold ${inputClass}`}
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase opacity-60">Durée Mensuelle (jours)</label>
                <input
                  type="number"
                  value={config.monthlyDays}
                  onChange={(e) => setConfig({ ...config, monthlyDays: Number(e.target.value) })}
                  className={`w-full mt-1 p-2.5 rounded-xl border font-bold ${inputClass}`}
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase opacity-60">Durée Annuelle (jours)</label>
                <input
                  type="number"
                  value={config.yearlyDays}
                  onChange={(e) => setConfig({ ...config, yearlyDays: Number(e.target.value) })}
                  className={`w-full mt-1 p-2.5 rounded-xl border font-bold ${inputClass}`}
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] font-bold uppercase opacity-60">N° Marchand MVola</label>
                <input
                  type="text"
                  value={config.mvolaMerchant}
                  onChange={(e) => setConfig({ ...config, mvolaMerchant: e.target.value })}
                  className={`w-full mt-1 p-2.5 rounded-xl border font-bold ${inputClass}`}
                />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] font-bold uppercase opacity-60">Code USSD MVola</label>
                <input
                  type="text"
                  value={config.mvolaUssdTemplate}
                  onChange={(e) => setConfig({ ...config, mvolaUssdTemplate: e.target.value })}
                  className={`w-full mt-1 p-2.5 rounded-xl border font-mono font-bold ${inputClass}`}
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingConfig}
              className="px-5 py-2.5 rounded-xl bg-blue-500 text-white font-black text-xs uppercase"
            >
              {savingConfig ? 'Enregistrement...' : 'Enregistrer la configuration'}
            </button>
          </form>
        )}
      </main>
    </div>
  );
};

export default AdminPage;
