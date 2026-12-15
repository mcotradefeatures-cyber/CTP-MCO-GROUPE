import React, { useState, useEffect, useCallback } from 'react';
import { User } from '../types';
import { ADMIN_PHONE, formatPhoneDisplay } from '../utils/phone';

interface AdminPageProps {
  token: string;
  currentUser: User;
  onClose: () => void;
  theme: 'color' | 'day' | 'night';
}

const AdminPage: React.FC<AdminPageProps> = ({ token, currentUser, onClose, theme }) => {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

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

  useEffect(() => {
    if (!isAuthorizedAdmin) return;
    fetchUsers();
  }, [isAuthorizedAdmin, fetchUsers]);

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
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Erreur blocage');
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

  const bgClass = theme === 'night' ? 'bg-[#1a1a1a] text-white' : 'bg-white text-black';
  const borderClass = theme === 'night' ? 'border-white/10' : 'border-black/10';
  const inputClass =
    theme === 'night'
      ? 'bg-[#2a2a2a] border-white/15 text-white'
      : 'bg-white border-gray-200 text-black';

  return (
    <div className={`fixed inset-0 z-[110] flex flex-col ${bgClass}`}>
      <header className={`p-3 px-4 border-b ${borderClass} flex flex-wrap justify-between items-center gap-3 shrink-0`}>
        <div>
          <h1 className="text-sm font-black uppercase tracking-tight">
            Console Administration MCO
          </h1>
          <p className="text-[10px] font-bold opacity-50">
            Admin exclusif : {formatPhoneDisplay(ADMIN_PHONE)} • {users.length} utilisateur{users.length > 1 ? 's' : ''}
          </p>
        </div>

        <button
          onClick={onClose}
          className="w-7 h-7 rounded-full flex items-center justify-center bg-red-500 text-white text-xs"
          title="Fermer"
        >
          <i className="fa-solid fa-xmark"></i>
        </button>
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
            <option value="all">Tous les comptes</option>
            <option value="active">Actifs</option>
            <option value="suspended">Suspendus</option>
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
                  <th className="p-2.5">Statut</th>
                  <th className="p-2.5">Inscription</th>
                  <th className="p-2.5">Actions</th>
                </tr>
              </thead>
              <tbody className="text-xs">
                {users.map((u) => {
                  const isTargetAdmin = u.phone_number === ADMIN_PHONE;

                  return (
                    <tr key={u.id} className={`border-b ${borderClass} hover:bg-black/5 dark:hover:bg-white/5`}>
                      <td className="p-2.5 font-black whitespace-nowrap">
                        <div>{u.phone_number}</div>
                        <div className="text-[10px] font-bold opacity-50">
                          {formatPhoneDisplay(u.phone_number)}
                        </div>
                      </td>
                      <td className="p-2.5 font-bold max-w-[160px] truncate">
                        {u.company_name || '—'}
                        {isTargetAdmin && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-500 text-[9px] uppercase">
                            Admin
                          </span>
                        )}
                      </td>
                      <td className="p-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                            u.is_blacklisted
                              ? 'bg-rose-500/20 text-rose-500'
                              : 'bg-green-500/15 text-green-500'
                          }`}
                        >
                          {u.is_blacklisted ? 'Suspendu' : 'Actif'}
                        </span>
                      </td>
                      <td className="p-2.5 text-[11px] font-bold opacity-60 whitespace-nowrap">
                        {new Date(u.created_at).toLocaleDateString('fr-FR')}
                      </td>
                      <td className="p-2.5">
                        {isTargetAdmin ? (
                          <span className="text-[10px] font-bold opacity-50 uppercase">
                            Administrateur principal
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              onClick={() => toggleBlacklist(u.id)}
                              className={`px-2.5 py-1 rounded text-[10px] font-bold ${
                                u.is_blacklisted
                                  ? 'bg-green-500 text-white'
                                  : 'bg-amber-500/15 text-amber-600'
                              }`}
                            >
                              {u.is_blacklisted ? 'Débloquer' : 'Suspendre'}
                            </button>
                            <button
                              onClick={() => deleteUser(u.id)}
                              className="px-2.5 py-1 rounded bg-red-500/15 text-red-500 text-[10px] font-bold"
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
      </main>
    </div>
  );
};

export default AdminPage;
