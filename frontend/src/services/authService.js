import { getSupabase } from './supabaseClient';

const LOCAL_STORAGE_KEY_SESSION = 'cdi_auth_session';

export const DEFAULT_BASE_USERS = [
  {
    id: 'user-virginie',
    name: 'Virginie',
    role: 'manager',
    canManage: true,
    canViewManagement: true,
    avatar: '👩‍🏫',
    color: '#DB2777',
    hourlyRate: 9.55,
    hasPassword: false,
    createdAt: '2026-09-01T00:00:00.000Z'
  },
  {
    id: 'user-kristell',
    name: 'Kristell',
    role: 'manager',
    canManage: true,
    canViewManagement: true,
    avatar: '👩‍🏫',
    color: '#D97706',
    hourlyRate: 9.55,
    hasPassword: false,
    createdAt: '2026-09-01T00:00:00.000Z'
  },
  {
    id: 'moniteur-1',
    name: 'Noah',
    role: 'monitor',
    canManage: false,
    canViewManagement: true,
    avatar: '👨‍🎓',
    color: '#7C3AED',
    bgLight: '#EFF6FF',
    border: '#93C5FD',
    hourlyRate: 9.55,
    hasPassword: false,
    createdAt: '2026-09-01T00:00:00.000Z'
  },
  {
    id: 'moniteur-2',
    name: 'Lucas',
    role: 'monitor',
    canManage: false,
    canViewManagement: false,
    avatar: '👨‍🎓',
    color: '#475569',
    bgLight: '#ECFDF5',
    border: '#6EE7B7',
    hourlyRate: 9.55,
    hasPassword: false,
    createdAt: '2026-09-01T00:00:00.000Z'
  }
];

function sanitizeUser(u) {
  if (!u) return null;
  const isManager = u.role === 'manager' || u.isManager === true;
  const canViewManagement = isManager || u.canViewManagement === true || u.name === 'Noah' || u.id === 'moniteur-1';
  const canManage = isManager || u.canManage === true;
  return {
    id: u.id,
    name: u.name,
    role: u.role || (isManager ? 'manager' : 'monitor'),
    isManager,
    canManage,
    canViewManagement,
    avatar: u.avatar || (isManager ? '👩‍🏫' : '👨‍🎓'),
    color: u.color || '#2563EB',
    hourlyRate: u.hourlyRate !== undefined ? Number(u.hourlyRate) : 9.55,
    hasPassword: Boolean(u.hasPassword),
    createdAt: u.createdAt
  };
}

async function invokeAuthFunction(body) {
  const supabase = getSupabase();
  if (!supabase) {
    return { success: false, error: 'Supabase non connecté.' };
  }

  try {
    const { data, error } = await supabase.functions.invoke('cdi-auth', { body });

    if (error) {
      let errorPayload = null;
      const status = error.context?.status;

      try {
        if (error.context && typeof error.context.clone === 'function') {
          errorPayload = await error.context.clone().json();
        } else if (error.context && typeof error.context.json === 'function') {
          errorPayload = await error.context.json();
        } else if (error.context && typeof error.context.text === 'function') {
          const text = await error.context.text();
          errorPayload = JSON.parse(text);
        }
      } catch (_) {
        // Ignore JSON parse failures on non-JSON error responses
      }

      if (errorPayload && typeof errorPayload === 'object') {
        return {
          success: false,
          status,
          ...errorPayload,
          error: errorPayload.error || errorPayload.message || error.message || 'Erreur lors de la requête.'
        };
      }

      return {
        success: false,
        status,
        error: error.message || 'Erreur lors de l\'appel au service d\'authentification.'
      };
    }

    return data || { success: false, error: 'Réponse vide du service d\'authentification.' };
  } catch (err) {
    return {
      success: false,
      error: err?.message || 'Erreur réseau lors de l\'authentification.'
    };
  }
}

export const authService = {
  // Session utilisateur locale (cache UI)
  getCurrentUser() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY_SESSION);
      if (!raw) return null;
      return sanitizeUser(JSON.parse(raw));
    } catch (e) {
      return null;
    }
  },

  setCurrentUser(user) {
    if (!user) {
      localStorage.removeItem(LOCAL_STORAGE_KEY_SESSION);
    } else {
      localStorage.setItem(LOCAL_STORAGE_KEY_SESSION, JSON.stringify(sanitizeUser(user)));
    }
  },

  async logout() {
    localStorage.removeItem(LOCAL_STORAGE_KEY_SESSION);
    const supabase = getSupabase();
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch (err) {
        console.error('Erreur Supabase signOut:', err);
      }
    }
  },

  // Restaurer et valider la session JWT Supabase au démarrage
  async restoreSession() {
    const supabase = getSupabase();
    if (!supabase) {
      return this.getCurrentUser();
    }

    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error || !session) {
        localStorage.removeItem(LOCAL_STORAGE_KEY_SESSION);
        return null;
      }

      const res = await invokeAuthFunction({ action: 'me' });
      if (res.success && res.user) {
        const sanitized = sanitizeUser(res.user);
        this.setCurrentUser(sanitized);
        return sanitized;
      }

      // Si le token JWT est refusé côté serveur (401/403/404), purger la session
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        localStorage.removeItem(LOCAL_STORAGE_KEY_SESSION);
        await supabase.auth.signOut().catch(() => {});
        return null;
      }

      // En cas d'erreur réseau temporaire, conserver le profil en cache
      return this.getCurrentUser();
    } catch (err) {
      console.error('Erreur restoreSession:', err);
      return this.getCurrentUser();
    }
  },

  // 1a. Récupérer les profils publics pour l'écran de connexion (sans hourlyRate ni password_hash)
  async getProfiles() {
    const supabase = getSupabase();
    if (!supabase) {
      return DEFAULT_BASE_USERS.map(sanitizeUser);
    }

    const res = await invokeAuthFunction({ action: 'list-profiles' });
    if (res.success && Array.isArray(res.users)) {
      return res.users.map(sanitizeUser);
    }

    console.error('Erreur Edge Function list-profiles:', res.error);
    return DEFAULT_BASE_USERS.map(sanitizeUser);
  },

  // 1b. Récupérer la liste complète des utilisateurs (si session active) ou les profils publics
  async getUsers() {
    const supabase = getSupabase();
    if (!supabase) {
      return DEFAULT_BASE_USERS.map(sanitizeUser);
    }

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session) {
        const res = await invokeAuthFunction({ action: 'list-users' });
        if (res.success && Array.isArray(res.users)) {
          return res.users.map(sanitizeUser);
        }
      }
    } catch (err) {
      console.error('Erreur getUsers:', err);
    }

    return await this.getProfiles();
  },

  // 2. Vérifier un utilisateur (1ère connexion vs mot de passe existant)
  async checkUser(name) {
    if (!name) return { success: false, error: 'Veuillez sélectionner un profil.' };

    const supabase = getSupabase();
    if (!supabase) {
      const fallback = DEFAULT_BASE_USERS.find(
        u => u.name.trim().toLowerCase() === name.trim().toLowerCase()
      );
      if (fallback) {
        return { success: true, user: sanitizeUser(fallback), isFirstLogin: true };
      }
      return { success: false, error: `Profil « ${name} » non trouvé.` };
    }

    const res = await invokeAuthFunction({ action: 'check-user', name });
    if (res.success && res.user) {
      return {
        success: true,
        user: sanitizeUser(res.user),
        isFirstLogin: Boolean(res.isFirstLogin)
      };
    }

    return { success: false, error: res.error || `Profil « ${name} » non trouvé.` };
  },

  // 3. Première connexion : création du mot de passe + ouverture session JWT
  async setupPassword(name, password) {
    if (!name || !password) {
      return { success: false, error: 'Prénom et mot de passe requis.' };
    }
    if (password.length < 4) {
      return { success: false, error: 'Le mot de passe doit comporter au moins 4 caractères.' };
    }

    const supabase = getSupabase();
    if (!supabase) {
      return { success: false, error: 'Supabase non connecté.' };
    }

    const res = await invokeAuthFunction({ action: 'setup-password', name, password });
    if (!res.success) {
      return { success: false, error: res.error || 'Impossible d\'enregistrer le mot de passe.' };
    }

    if (res.session) {
      const { error: sessionError } = await supabase.auth.setSession(res.session);
      if (sessionError) {
        return { success: false, error: sessionError.message || 'Impossible d\'initialiser la session JWT.' };
      }
    }

    if (res.user) {
      const sanitized = sanitizeUser(res.user);
      this.setCurrentUser(sanitized);
      return {
        success: true,
        user: sanitized,
        message: res.message || 'Mot de passe créé avec succès !'
      };
    }

    return { success: false, error: 'Réponse utilisateur invalide.' };
  },

  // 4. Connexion standard avec mot de passe + ouverture session JWT
  async login(name, password) {
    if (!name || !password) {
      return { success: false, error: 'Prénom et mot de passe requis.' };
    }

    const supabase = getSupabase();
    if (!supabase) {
      return { success: false, error: 'Supabase non connecté.' };
    }

    const res = await invokeAuthFunction({ action: 'login', name, password });
    if (!res.success) {
      return {
        success: false,
        isFirstLogin: Boolean(res.isFirstLogin),
        error: res.error || 'Connexion échouée.'
      };
    }

    if (res.session) {
      const { error: sessionError } = await supabase.auth.setSession(res.session);
      if (sessionError) {
        return { success: false, error: sessionError.message || 'Impossible d\'initialiser la session JWT.' };
      }
    }

    if (res.user) {
      const sanitized = sanitizeUser(res.user);
      this.setCurrentUser(sanitized);
      return { success: true, user: sanitized };
    }

    return { success: false, error: 'Réponse utilisateur invalide.' };
  },

  // 5. Créer un nouveau membre (Manageuses uniquement côté serveur)
  async createUser(userData) {
    const isManagerRole = userData.role === 'manager';
    const payload = {
      name: userData.name?.trim(),
      role: isManagerRole ? 'manager' : 'monitor',
      hourlyRate: Number(userData.hourlyRate) || 9.55,
      color: userData.color || '#2563EB',
      avatar: userData.avatar || (isManagerRole ? '👩‍🏫' : '👨‍🎓')
    };

    const res = await invokeAuthFunction({ action: 'create-user', userData: payload });
    if (res.success && res.user) {
      return {
        success: true,
        user: sanitizeUser(res.user),
        message: res.message || `Le profil « ${payload.name} » a été ajouté avec succès !`
      };
    }

    return { success: false, error: res.error || 'Erreur lors de la création de l\'utilisateur.' };
  },

  // 6. Modifier un utilisateur (Manageuses ou auto-édition couleur/avatar pour moniteur)
  async updateUser(id, userData) {
    if (userData?.resetPassword) {
      return await this.resetPassword(id);
    }

    const cleanData = {};
    if (userData.name !== undefined) cleanData.name = userData.name.trim();
    if (userData.role !== undefined) cleanData.role = userData.role;
    if (userData.hourlyRate !== undefined) cleanData.hourlyRate = Number(userData.hourlyRate);
    if (userData.color !== undefined) cleanData.color = userData.color;
    if (userData.avatar !== undefined) cleanData.avatar = userData.avatar;

    const res = await invokeAuthFunction({
      action: 'update-user',
      id,
      userData: cleanData
    });

    if (res.success && res.user) {
      const sanitized = sanitizeUser(res.user);
      const current = this.getCurrentUser();
      if (current && current.id === id) {
        this.setCurrentUser(sanitized);
      }
      return { success: true, user: sanitized };
    }

    return { success: false, error: res.error || 'Erreur mise à jour utilisateur.' };
  },

  // 7. Supprimer un utilisateur (Manageuses uniquement côté serveur)
  async deleteUser(id) {
    const res = await invokeAuthFunction({ action: 'delete-user', id });
    if (res.success) {
      return { success: true };
    }
    return { success: false, error: res.error || 'Erreur lors de la suppression de l\'utilisateur.' };
  },

  // 8. Réinitialiser le mot de passe (Manageuses uniquement côté serveur)
  async resetPassword(id) {
    const res = await invokeAuthFunction({ action: 'reset-password', id });
    if (res.success) {
      return { success: true };
    }
    return { success: false, error: res.error || 'Erreur lors de la réinitialisation du mot de passe.' };
  }
};
