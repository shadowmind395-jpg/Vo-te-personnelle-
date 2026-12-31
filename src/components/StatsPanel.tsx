import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Eye,
  FolderOpen,
  Globe,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { formatBytes, formatDate } from '../utils/format';
import type {
  AdminStatsSummary,
  BrokenFileReport,
  OwnerStatsSummary,
} from '../types';

interface StatsPanelProps {
  getIdToken: () => Promise<string>;
}

export const StatsPanel: React.FC<StatsPanelProps> = ({ getIdToken }) => {
  const [ownerStats, setOwnerStats] = useState<OwnerStatsSummary | null>(null);
  const [adminStats, setAdminStats] = useState<AdminStatsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/stats', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Impossible de charger les statistiques.');
      }
      const summary = data as OwnerStatsSummary;
      setOwnerStats(summary);

      if (summary.isAdmin) {
        const adminRes = await fetch('/api/admin/stats', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (adminRes.ok) {
          const adminData = (await adminRes.json()) as AdminStatsSummary;
          setAdminStats(adminData);
        } else {
          setAdminStats(null);
        }
      } else {
        setAdminStats(null);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Erreur lors du chargement des statistiques.',
      );
    } finally {
      setLoading(false);
    }
  }, [getIdToken]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleToggleReport = async (report: BrokenFileReport) => {
    if (busyReportId) return;
    setBusyReportId(report.id);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const nextResolved = !report.resolved;
      const res = await fetch(
        `/api/vault/reports/${encodeURIComponent(report.id)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ resolved: nextResolved }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Impossible de mettre à jour le signalement.');
      }
      setOwnerStats((prev) => {
        if (!prev) return prev;
        const reports = prev.reports.map((r) =>
          r.id === report.id ? { ...r, resolved: nextResolved } : r,
        );
        return {
          ...prev,
          reports,
          openReportsCount: reports.filter((r) => !r.resolved).length,
        };
      });
      setAdminStats((prev) => {
        if (!prev) return prev;
        const recentReports = prev.recentReports.map((r) =>
          r.id === report.id ? { ...r, resolved: nextResolved } : r,
        );
        return {
          ...prev,
          recentReports,
          openReportsCount: Math.max(
            0,
            prev.openReportsCount + (nextResolved ? -1 : 1),
          ),
        };
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Impossible de mettre à jour le signalement.',
      );
    } finally {
      setBusyReportId(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse"
            />
          ))}
        </div>
        <div className="h-48 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (errorMsg && !ownerStats) {
    return (
      <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-5 flex items-center justify-between gap-4 text-sm">
        <span>{errorMsg}</span>
        <button
          type="button"
          onClick={() => void loadStats()}
          className="px-3 py-1.5 text-xs font-semibold bg-white border border-red-200 rounded-lg hover:bg-red-100"
        >
          Réessayer
        </button>
      </div>
    );
  }

  if (!ownerStats) return null;

  const maxDailyVisits = Math.max(
    1,
    ...(adminStats?.dailySeries || []).map((d) => d.visits),
  );

  return (
    <div className="space-y-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Statistiques de votre espace
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Suivi de vos liens partagés et des signalements de lecture.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadStats()}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Actualiser</span>
        </button>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {errorMsg}
        </div>
      )}

      {/* Owner Storage Meter */}
      {ownerStats.storage && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-900">
              Espace partagé Backblaze B2 (gratuit)
            </span>
            <span className="font-mono text-slate-700 tabular-nums">
              {formatBytes(ownerStats.storage.b2UsedBytes)} /{' '}
              {formatBytes(ownerStats.storage.b2QuotaBytes)}
            </span>
          </div>
          {(() => {
            const pct = Math.min(
              100,
              Math.round(
                (ownerStats.storage.b2UsedBytes / Math.max(1, ownerStats.storage.b2QuotaBytes)) *
                  100,
              ),
            );
            const barColor =
              pct >= 95 ? 'bg-red-600' : pct >= 80 ? 'bg-amber-500' : 'bg-blue-600';
            return (
              <>
                <div className="h-2.5 w-full bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all rounded-full ${barColor}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                  <span>
                    {pct}% utilisé · {ownerStats.storage.b2FileCount} fichier(s) sur Backblaze B2
                  </span>
                  <span>
                    {ownerStats.storage.gdriveCount} sur Google Drive ·{' '}
                    {ownerStats.storage.externalCount} lien(s) externe(s) (0 Go B2)
                  </span>
                </div>
              </>
            );
          })()}
        </section>
      )}

      {/* Owner KPIs */}
      <div
        className={`grid grid-cols-2 ${ownerStats.isAdmin ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-4`}
      >
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
            <FolderOpen className="w-4 h-4 text-blue-600" />
            <span>Fichiers publiés</span>
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums">
            {ownerStats.totalFiles}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
            <KeyRound className="w-4 h-4 text-emerald-600" />
            <span>Liens actifs</span>
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums">
            {ownerStats.activeShares}{' '}
            <span className="text-xs font-normal text-slate-400">
              / {ownerStats.totalShares}
            </span>
          </p>
        </div>

        {ownerStats.isAdmin && (
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
              <Eye className="w-4 h-4 text-indigo-600" />
              <span>Déverrouillages reçus</span>
            </div>
            <p className="text-2xl font-bold text-slate-900 tabular-nums">
              {ownerStats.totalShareUnlocks ?? 0}
            </p>
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
            <AlertTriangle
              className={`w-4 h-4 ${
                ownerStats.openReportsCount > 0
                  ? 'text-amber-600'
                  : 'text-slate-400'
              }`}
            />
            <span>Signalements ouverts</span>
          </div>
          <p className="text-2xl font-bold text-slate-900 tabular-nums">
            {ownerStats.openReportsCount}
          </p>
        </div>
      </div>

      {/* Owner Shares Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            {ownerStats.isAdmin
              ? 'Performance de vos liens partagés'
              : 'Vos liens partagés'}
          </h3>
        </div>
        {ownerStats.shares.length === 0 ? (
          <div className="p-6 text-xs text-slate-500 text-center">
            Aucun lien partagé pour le moment.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500 font-medium">
                  <th className="py-2.5 px-5">Lien</th>
                  <th className="py-2.5 px-3">Statut</th>
                  {ownerStats.isAdmin && (
                    <>
                      <th className="py-2.5 px-3 text-right">Déverrouillages</th>
                      <th className="py-2.5 px-5 text-right">Dernier accès</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ownerStats.shares.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 font-medium text-slate-900">
                      {s.title}
                      <span className="block font-mono text-[11px] text-slate-400">
                        /s/{s.slug}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`text-[11px] font-medium ${
                          s.isActive ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {s.isActive ? 'Actif' : 'Désactivé'}
                      </span>
                    </td>
                    {ownerStats.isAdmin && (
                      <>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900 tabular-nums">
                          {s.accessCount ?? 0}
                        </td>
                        <td className="py-2.5 px-5 text-right text-slate-500 tabular-nums whitespace-nowrap">
                          {s.lastAccessAt ? formatDate(s.lastAccessAt) : '—'}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Owner Reports */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Signalements de lecture ({ownerStats.reports.length})
          </h3>
          {ownerStats.openReportsCount > 0 && (
            <span className="px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-800 rounded-full tabular-nums">
              {ownerStats.openReportsCount} à vérifier
            </span>
          )}
        </div>
        {ownerStats.reports.length === 0 ? (
          <div className="p-6 text-xs text-slate-500 text-center">
            Aucun problème signalé par vos visiteurs.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {ownerStats.reports.map((report) => (
              <li
                key={report.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        report.resolved
                          ? 'text-slate-400 line-through'
                          : 'text-slate-900'
                      }`}
                    >
                      {report.fileName}
                    </span>
                    <span className="px-2 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-700 rounded">
                      {report.reason}
                    </span>
                    {report.resolved && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                        <CheckCircle2 className="w-3 h-3" />
                        Résolu
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Lien : {report.shareTitle} · {formatDate(report.createdAt)}
                  </p>
                  {report.note && (
                    <p className="text-xs text-slate-600 italic">« {report.note} »</p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busyReportId === report.id}
                  onClick={() => void handleToggleReport(report)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50 shrink-0 self-start sm:self-auto"
                >
                  {report.resolved ? 'Rouvrir' : 'Marquer résolu'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ADMIN-ONLY GLOBAL TRAFFIC SECTION */}
      {ownerStats.isAdmin && adminStats && (
        <section className="pt-4 border-t-2 border-blue-200 space-y-5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Trafic global du site (Administrateur)
              </h2>
              <p className="text-xs text-slate-500">
                Section visible uniquement par le compte administrateur vérifié.
                Visiteurs comptés de façon anonyme (empreinte hachée, aucune adresse IP stockée).
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-blue-200 rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
                <Globe className="w-4 h-4 text-blue-600" />
                <span>Visites totales</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {adminStats.totalVisits}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                Aujourd’hui : {adminStats.visitsToday}
              </p>
            </div>

            <div className="bg-white border border-blue-200 rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
                <Users className="w-4 h-4 text-emerald-600" />
                <span>Visiteurs uniques</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {adminStats.uniqueLast7Days}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                7 j · Aujourd’hui : {adminStats.uniqueToday} · 30 j :{' '}
                {adminStats.uniqueLast30Days}
              </p>
            </div>

            <div className="bg-white border border-blue-200 rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
                <BarChart3 className="w-4 h-4 text-indigo-600" />
                <span>Créateurs &amp; fichiers</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {adminStats.totalCreators}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {adminStats.totalFiles} fichiers · {adminStats.totalShares} liens
              </p>
            </div>

            <div className="bg-white border border-blue-200 rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>Signalements globaux</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {adminStats.openReportsCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {adminStats.totalShareUnlocks} déverrouillages cumulés
              </p>
            </div>
          </div>

          {/* 14-day Bar Chart */}
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Visites des 14 derniers jours
              </h3>
              <span className="text-[11px] text-slate-500">
                Barre bleue : visites · Barre verte : visiteurs uniques
              </span>
            </div>
            <div className="flex gap-1.5 items-end h-36">
              {adminStats.dailySeries.map((day) => {
                const vHeight = Math.max(
                  day.visits > 0 ? 6 : 2,
                  Math.round((day.visits / maxDailyVisits) * 100),
                );
                const uHeight = Math.max(
                  day.unique > 0 ? 6 : 0,
                  Math.round((day.unique / maxDailyVisits) * 100),
                );
                const label = day.date.slice(5);
                return (
                  <div
                    key={day.date}
                    className="flex-1 flex flex-col items-center justify-end h-full gap-1 min-w-0"
                    title={`${day.date} : ${day.visits} visite(s), ${day.unique} unique(s)`}
                  >
                    <div className="w-full flex items-end justify-center gap-0.5 flex-1">
                      <div
                        className="w-2 bg-blue-500 rounded-t transition-all"
                        style={{ height: `${vHeight}%` }}
                      />
                      {day.unique > 0 && (
                        <div
                          className="w-2 bg-emerald-500 rounded-t transition-all"
                          style={{ height: `${uHeight}%` }}
                        />
                      )}
                    </div>
                    <span className="text-[9px] text-slate-500 tabular-nums truncate w-full text-center">
                      {label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Top 10 Shares */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Top 10 des liens les plus ouverts
              </h3>
            </div>
            {adminStats.topShares.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">
                Aucun lien partagé sur la plateforme.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-500 font-medium">
                      <th className="py-2.5 px-5">Titre du lien</th>
                      <th className="py-2.5 px-3">Créateur</th>
                      <th className="py-2.5 px-3 text-right">Déverrouillages</th>
                      <th className="py-2.5 px-5 text-right">Dernier accès</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {adminStats.topShares.map((s) => (
                      <tr key={s.slug} className="hover:bg-slate-50">
                        <td className="py-2.5 px-5 font-medium text-slate-900">
                          {s.title}
                          <span className="block font-mono text-[11px] text-slate-400">
                            /s/{s.slug}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">{s.ownerName}</td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900 tabular-nums">
                          {s.accessCount}
                        </td>
                        <td className="py-2.5 px-5 text-right text-slate-500 tabular-nums whitespace-nowrap">
                          {s.lastAccessAt ? formatDate(s.lastAccessAt) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Global Recent Reports */}
          {adminStats.recentReports.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  Signalements récents sur tout le site
                </h3>
              </div>
              <ul className="divide-y divide-slate-100">
                {adminStats.recentReports.map((report) => (
                  <li
                    key={report.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {report.fileName}{' '}
                        <span className="font-normal text-slate-500">
                          — {report.reason} ({report.shareTitle})
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatDate(report.createdAt)}
                        {report.note ? ` · « ${report.note} »` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyReportId === report.id}
                      onClick={() => void handleToggleReport(report)}
                      className="px-3 py-1 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50 shrink-0 self-start sm:self-auto"
                    >
                      {report.resolved ? 'Rouvrir' : 'Marquer résolu'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
