import { useState, useEffect, useCallback, useMemo } from 'react';
import { dataService } from '../services/dataService';
import { authService } from '../services/authService';
import { getSupabase, isSupabaseConfigured } from '../services/supabaseClient';
import { calculateDuration, DAYS_FR, formatHours } from '../utils/timeUtils';

export function useShiftsData() {
  const now = new Date();
  const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  // État utilisateur connecté (vérifié au montage via restoreSession si Supabase actif)
  const [currentUser, setCurrentUserState] = useState(() => (
    isSupabaseConfigured() ? null : authService.getCurrentUser()
  ));
  const [authLoading, setAuthLoading] = useState(() => isSupabaseConfigured());

  const [selectedMonth, setSelectedMonth] = useState(currentMonthStr);
  const [selectedMonitorFilter, setSelectedMonitorFilter] = useState('ALL');
  const [activeUserMonitorId, setActiveUserMonitorId] = useState(() => {
    const user = authService.getCurrentUser();
    return user && user.role === 'monitor' ? user.id : 'moniteur-1';
  });

  const [monitors, setMonitors] = useState([]);
  const [teamMembers, setTeamMembers] = useState([]);
  const [settings, setSettings] = useState({});
  const [shifts, setShifts] = useState([]);
  const [asfRecords, setAsfRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isSynced, setIsSynced] = useState(true);
  const [dataSource, setDataSource] = useState('local'); // 'supabase', 'api', 'local'

  const setCurrentUser = useCallback((user) => {
    authService.setCurrentUser(user);
    setCurrentUserState(user);
    if (user && user.role === 'monitor') {
      setActiveUserMonitorId(user.id);
    }
  }, []);

  const logout = useCallback(async () => {
    await authService.logout();
    setCurrentUserState(null);
    setMonitors([]);
    setTeamMembers([]);
    setShifts([]);
    setAsfRecords([]);
  }, []);

  // Charger les moniteurs, l'équipe complète et les paramètres
  const fetchMonitorsAndSettings = useCallback(async () => {
    try {
      const [{ monitors: mList, settings: sData, source }, uList] = await Promise.all([
        dataService.getMonitorsAndSettings(),
        authService.getUsers()
      ]);
      setMonitors(mList || []);
      setTeamMembers(uList || []);
      setSettings(sData || {});
      setDataSource(source);
      if (mList && mList.length > 0 && !activeUserMonitorId) {
        setActiveUserMonitorId(mList[0].id);
      }
    } catch (err) {
      console.error('Erreur fetchMonitorsAndSettings:', err);
    }
  }, [activeUserMonitorId]);

  // Charger les créneaux pour le mois sélectionné
  const fetchShifts = useCallback(async () => {
    try {
      const { shifts: sList, source } = await dataService.getShifts(selectedMonth, selectedMonitorFilter);
      const normalizedShifts = (sList || []).map(s => ({
        ...s,
        durationHours: (s.startTime && s.endTime) 
          ? calculateDuration(s.startTime, s.endTime) 
          : (Number(s.durationHours) || 0)
      }));
      setShifts(normalizedShifts);
      setDataSource(source);
    } catch (err) {
      console.error('Erreur fetchShifts:', err);
    }
  }, [selectedMonth, selectedMonitorFilter]);

  // Charger les déclarations ASF (RH) pour le mois sélectionné
  const fetchAsfRecords = useCallback(async () => {
    try {
      const { asfRecords: list } = await dataService.getAsfRecords(selectedMonth);
      setAsfRecords(list || []);
    } catch (err) {
      console.error('Erreur fetchAsfRecords:', err);
    }
  }, [selectedMonth]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    await Promise.all([fetchMonitorsAndSettings(), fetchShifts(), fetchAsfRecords()]);
    setLoading(false);
  }, [fetchMonitorsAndSettings, fetchShifts, fetchAsfRecords]);

  // Détection des conflits / chevauchements
  const conflicts = useMemo(() => {
    const list = [];
    for (let i = 0; i < shifts.length; i++) {
      for (let j = i + 1; j < shifts.length; j++) {
        const s1 = shifts[i];
        const s2 = shifts[j];
        if (s1.date === s2.date) {
          if (s1.startTime < s2.endTime && s2.startTime < s1.endTime) {
            list.push({
              shift1: s1,
              shift2: s2,
              type: s1.monitorId === s2.monitorId ? 'SAME_MONITOR_OVERLAP' : 'CONCURRENT_SHIFTS'
            });
          }
        }
      }
    }
    return list;
  }, [shifts]);

  // Calcul des statistiques salaires, heures et fréquentation
  const stats = useMemo(() => {
    if (!monitors.length) return null;

    const monthShifts = shifts.filter(s => s.date.startsWith(selectedMonth));

    // Stats par moniteur
    const monitorStats = monitors.map(m => {
      const mShifts = monthShifts.filter(s => s.monitorId === m.id);
      const totalHours = Number(mShifts.reduce((acc, s) => acc + (s.durationHours || 0), 0).toFixed(2));
      const rate = m.hourlyRate || 9.55;
      const estimatedSalary = Number((totalHours * rate).toFixed(2));
      const totalVisitors = mShifts.reduce((acc, s) => acc + (Number(s.visitorsCount) || 0), 0);
      const avgVisitors = mShifts.length > 0 ? Number((totalVisitors / mShifts.length).toFixed(1)) : 0;

      // Déclaration ASF (heures et salaire déclarés aux RH)
      const asf = (asfRecords || []).find(r => r.monitorId === m.id && r.month === selectedMonth);
      const hasAsf = Boolean(asf && asf.asfHours !== undefined);
      const asfHours = hasAsf ? Number(asf.asfHours) : totalHours;
      const asfSalary = hasAsf ? Number(asf.asfSalary) : estimatedSalary;
      const asfStatus = hasAsf ? (asf.status || 'declared') : 'pending';
      const asfDeclaredBy = asf?.declaredBy || null;
      const asfDeclaredAt = asf?.declaredAt || null;
      const asfNotes = asf?.notes || '';
      const hoursDelta = Number((asfHours - totalHours).toFixed(2));
      const salaryDelta = Number((asfSalary - estimatedSalary).toFixed(2));

      return {
        monitorId: m.id,
        name: m.name,
        color: m.color,
        avatar: m.avatar,
        hourlyRate: rate,
        totalHours,
        formattedHours: formatHours(totalHours),
        shiftsCount: mShifts.length,
        estimatedSalary,
        totalVisitors,
        avgVisitors,
        shifts: mShifts,
        // Données officielles RH / ASF
        hasAsf,
        asfRecord: asf || null,
        asfHours,
        formattedAsfHours: formatHours(asfHours),
        asfSalary,
        asfStatus,
        asfDeclaredBy,
        asfDeclaredAt,
        asfNotes,
        hoursDelta,
        salaryDelta
      };
    });

    const totalCdiHours = Number(monitorStats.reduce((acc, m) => acc + m.totalHours, 0).toFixed(2));
    const totalCdiBudget = Number(monitorStats.reduce((acc, m) => acc + m.estimatedSalary, 0).toFixed(2));
    const totalAsfHours = Number(monitorStats.reduce((acc, m) => acc + m.asfHours, 0).toFixed(2));
    const totalAsfBudget = Number(monitorStats.reduce((acc, m) => acc + m.asfSalary, 0).toFixed(2));
    const totalMonthVisitors = monthShifts.reduce((acc, s) => acc + (Number(s.visitorsCount) || 0), 0);
    const avgVisitorsPerShift = monthShifts.length > 0 ? Number((totalMonthVisitors / monthShifts.length).toFixed(1)) : 0;

    // Jour de pic de fréquentation
    let peakDay = null;
    monthShifts.forEach(s => {
      const v = Number(s.visitorsCount) || 0;
      if (v > 0 && (!peakDay || v > peakDay.count)) {
        const mon = monitors.find(m => m.id === s.monitorId);
        peakDay = {
          date: s.date,
          count: v,
          monitorName: mon?.name || 'Moniteur',
          time: `${s.startTime}-${s.endTime}`
        };
      }
    });

    const monitorStatsWithShare = monitorStats.map(m => ({
      ...m,
      percentage: totalCdiHours > 0 ? Number(((m.totalHours / totalCdiHours) * 100).toFixed(1)) : 0
    }));

    // Répartition de la fréquentation et des heures par jour de la semaine
    const dayNames = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
    const dayDistribution = dayNames.map((name, index) => {
      const dayShifts = monthShifts.filter(s => new Date(s.date + 'T00:00:00').getDay() === index);
      const m1Hours = dayShifts.filter(s => s.monitorId === monitors[0]?.id).reduce((a, b) => a + (b.durationHours || 0), 0);
      const m2Hours = dayShifts.filter(s => s.monitorId === monitors[1]?.id).reduce((a, b) => a + (b.durationHours || 0), 0);
      const dayVisitors = dayShifts.reduce((acc, s) => acc + (Number(s.visitorsCount) || 0), 0);
      const avgDayVisitors = dayShifts.length > 0 ? Number((dayVisitors / dayShifts.length).toFixed(1)) : 0;

      return {
        day: name,
        dayIndex: index,
        totalHours: Number((m1Hours + m2Hours).toFixed(2)),
        totalVisitors: dayVisitors,
        avgVisitors: avgDayVisitors,
        shiftsCount: dayShifts.length,
        [monitors[0]?.id || 'm1']: Number(m1Hours.toFixed(2)),
        [monitors[1]?.id || 'm2']: Number(m2Hours.toFixed(2))
      };
    }).filter(d => d.dayIndex >= 1 && d.dayIndex <= 6);

    // Évolution quotidienne de l'affluence dans le mois
    const [y, m] = selectedMonth.split('-');
    const daysInMonth = new Date(Number(y), Number(m), 0).getDate();
    const dailyAttendance = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${selectedMonth}-${String(day).padStart(2, '0')}`;
      const dShifts = monthShifts.filter(s => s.date === dateStr);
      const dayVisitors = dShifts.reduce((acc, s) => acc + (Number(s.visitorsCount) || 0), 0);
      const dayHours = dShifts.reduce((acc, s) => acc + (s.durationHours || 0), 0);
      
      dailyAttendance.push({
        day,
        dateStr,
        visitors: dayVisitors,
        hours: dayHours,
        shifts: dShifts
      });
    }

    return {
      month: selectedMonth,
      monitors: monitorStatsWithShare,
      totalCdiHours,
      formattedTotalCdiHours: formatHours(totalCdiHours),
      totalCdiBudget,
      totalAsfHours,
      formattedTotalAsfHours: formatHours(totalAsfHours),
      totalAsfBudget,
      totalMonthVisitors,
      avgVisitorsPerShift,
      peakDay,
      dayDistribution,
      dailyAttendance
    };
  }, [monitors, shifts, asfRecords, selectedMonth]);

  // Restaurer la session JWT au montage et écouter les changements d'authentification Supabase
  useEffect(() => {
    let active = true;
    const supabase = getSupabase();

    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    authService.restoreSession().then((user) => {
      if (!active) return;
      setCurrentUserState(user);
      if (user && user.role === 'monitor') {
        setActiveUserMonitorId(user.id);
      }
      setAuthLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;

      if (event === 'SIGNED_OUT' || !session) {
        authService.setCurrentUser(null);
        setCurrentUserState(null);
        setMonitors([]);
        setTeamMembers([]);
        setShifts([]);
        setAsfRecords([]);
      } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        const cached = authService.getCurrentUser();
        if (cached) {
          setCurrentUserState(cached);
          if (cached.role === 'monitor') {
            setActiveUserMonitorId(cached.id);
          }
        } else {
          authService.restoreSession().then((user) => {
            if (!active) return;
            setCurrentUserState(user);
            if (user && user.role === 'monitor') {
              setActiveUserMonitorId(user.id);
            }
          });
        }
      }
    });

    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, []);

  // Initialisation et Temps Réel (uniquement lorsque l'utilisateur est authentifié)
  useEffect(() => {
    if (authLoading || !currentUser) {
      setLoading(false);
      return;
    }

    refreshAll();

    const supabase = getSupabase();
    if (supabase) {
      setIsSynced(true);
      const channel = supabase
        .channel('cdi_realtime_changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, () => {
          fetchShifts();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'monitors' }, () => {
          fetchMonitorsAndSettings();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, () => {
          fetchMonitorsAndSettings();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'asf_records' }, () => {
          fetchAsfRecords();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            setIsSynced(true);
          }
        });

      return () => {
        supabase.removeChannel(channel);
      };
    } else {
      // Vérifier si on est en local avec un serveur Express actif
      const isLocalhost = typeof window !== 'undefined' && 
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

      if (isLocalhost) {
        try {
          const eventSource = new EventSource('/api/events');
          eventSource.onopen = () => setIsSynced(true);
          eventSource.onmessage = (event) => {
            try {
              const payload = JSON.parse(event.data);
              if (payload.type === 'SHIFTS_UPDATED') fetchShifts();
              if (payload.type === 'ASF_UPDATED') fetchAsfRecords();
              if (payload.type === 'MONITORS_UPDATED' || payload.type === 'SETTINGS_UPDATED' || payload.type === 'USERS_UPDATED') {
                fetchMonitorsAndSettings();
              }
            } catch (e) {}
          };
          eventSource.onerror = () => setIsSynced(true);
          return () => eventSource.close();
        } catch (e) {
          setIsSynced(true);
        }
      } else {
        setIsSynced(true);
      }
    }
  }, [authLoading, currentUser?.id, selectedMonth, selectedMonitorFilter]);

  // Actions CRUD
  const addShifts = async (shiftsPayload) => {
    const res = await dataService.addShifts(shiftsPayload);
    await refreshAll();
    return res;
  };

  const updateShift = async (id, updatePayload) => {
    const res = await dataService.updateShift(id, updatePayload);
    await refreshAll();
    return res;
  };

  const deleteShift = async (id) => {
    const res = await dataService.deleteShift(id);
    await refreshAll();
    return res;
  };

  const updateMonitor = async (id, monitorData) => {
    const res = await dataService.updateMonitor(id, monitorData);
    if (res?.success && res?.user && id === currentUser?.id) {
      setCurrentUserState(res.user);
    }
    await refreshAll();
    return res;
  };

  const addMonitor = async (memberData) => {
    const res = await dataService.addMonitor(memberData);
    if (res && res.member) {
      setTeamMembers(prev => {
        const filtered = prev.filter(u => u.id !== res.member.id);
        return [...filtered, res.member];
      });
      if (res.member.role !== 'manager') {
        setMonitors(prev => {
          const filtered = prev.filter(m => m.id !== res.member.id);
          return [...filtered, res.member];
        });
      }
    }
    await refreshAll();
    return res;
  };

  const deleteMonitor = async (id) => {
    const res = await dataService.deleteMonitor(id);
    setTeamMembers(prev => prev.filter(u => u.id !== id));
    setMonitors(prev => prev.filter(m => m.id !== id));
    await refreshAll();
    return res;
  };

  const resetPassword = async (id) => {
    const res = await dataService.resetPassword(id);
    await refreshAll();
    return res;
  };

  const updateSettings = async (settingsData) => {
    const res = await dataService.updateSettings(settingsData);
    await refreshAll();
    return res;
  };

  const updateVisitorsCount = async (shiftId, count) => {
    return await updateShift(shiftId, { visitorsCount: Number(count) });
  };

  const saveAsfRecord = async (record) => {
    const isManager = currentUser?.isManager || currentUser?.role === 'manager';
    if (!isManager) {
      return { success: false, error: 'Seules les manageuses peuvent déclarer ou modifier une ASF.' };
    }
    const res = await dataService.saveAsfRecord(record);
    await fetchAsfRecords();
    return res;
  };

  const deleteAsfRecord = async (id) => {
    const isManager = currentUser?.isManager || currentUser?.role === 'manager';
    if (!isManager) {
      return { success: false, error: 'Seules les manageuses peuvent supprimer une ASF.' };
    }
    const res = await dataService.deleteAsfRecord(id);
    await fetchAsfRecords();
    return res;
  };

  return {
    currentUser,
    authLoading,
    setCurrentUser,
    logout,
    monitors,
    teamMembers,
    settings,
    shifts,
    asfRecords,
    conflicts,
    stats,
    loading,
    isSynced,
    dataSource,
    selectedMonth,
    setSelectedMonth,
    selectedMonitorFilter,
    setSelectedMonitorFilter,
    activeUserMonitorId,
    setActiveUserMonitorId,
    addShifts,
    updateShift,
    deleteShift,
    updateMonitor,
    addMonitor,
    deleteMonitor,
    resetPassword,
    updateSettings,
    updateVisitorsCount,
    saveAsfRecord,
    deleteAsfRecord,
    refreshAsf: fetchAsfRecords,
    refreshAll
  };
}
