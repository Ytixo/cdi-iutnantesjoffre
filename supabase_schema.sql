-- ==============================================================================
-- SCHEMA SUPABASE : PLANNING CDI IUT DE NANTES & AUTHENTIFICATION JWT
-- Exécutez ce script dans l'éditeur SQL de votre projet Supabase (SQL Editor)
-- ==============================================================================

-- 1. Table des Utilisateurs & Authentification
CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'monitor', -- 'manager' ou 'monitor'
  avatar TEXT DEFAULT '👨‍🎓',
  color TEXT DEFAULT '#2563EB',
  hourly_rate NUMERIC DEFAULT 9.55,
  password_hash TEXT, -- NULL lors de la 1ère connexion (géré uniquement côté Edge Function)
  auth_user_id UUID UNIQUE,
  must_setup_password BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Migration idempotente si la table existait déjà
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_user_id UUID;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS must_setup_password BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_auth_user_id
  ON public.users(auth_user_id)
  WHERE auth_user_id IS NOT NULL;

-- 2. Table des Profils Moniteurs (Planning & Taux)
CREATE TABLE IF NOT EXISTS public.monitors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  bg_light TEXT,
  border TEXT,
  hourly_rate NUMERIC NOT NULL DEFAULT 9.55,
  avatar TEXT DEFAULT '👨‍🎓',
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 3. Table des Créneaux & Permanences CDI
CREATE TABLE IF NOT EXISTS public.shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  duration_hours NUMERIC NOT NULL DEFAULT 1.0,
  note TEXT DEFAULT 'Permanence accueil CDI',
  visitors_count INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shifts_monitor_id ON public.shifts(monitor_id);

-- 4. Table des Réglages Généraux
CREATE TABLE IF NOT EXISTS public.settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 5. Table des Déclarations ASF (Attestation de Service Fait / RH)
CREATE TABLE IF NOT EXISTS public.asf_records (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL,
  month TEXT NOT NULL, -- Format YYYY-MM
  asf_hours NUMERIC NOT NULL DEFAULT 0.0,
  hourly_rate NUMERIC NOT NULL DEFAULT 9.55,
  asf_salary NUMERIC NOT NULL DEFAULT 0.0,
  status TEXT DEFAULT 'declared', -- 'declared', 'draft', 'validated'
  declared_by TEXT DEFAULT 'Manageuse',
  declared_at TIMESTAMPTZ DEFAULT now(),
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(monitor_id, month)
);

-- 6. Données Initiales : Comptes de Base
-- Virginie (Manageuse), Kristell (Manageuse), Noah (Moniteur avec permissions consultation), Lucas (Moniteur)
INSERT INTO public.users (id, name, normalized_name, role, avatar, color, hourly_rate, password_hash, must_setup_password)
VALUES
  ('user-virginie', 'Virginie', 'virginie', 'manager', '👩‍🏫', '#DB2777', 9.55, NULL, true),
  ('user-kristell', 'Kristell', 'kristell', 'manager', '👩‍🏫', '#D97706', 9.55, NULL, true),
  ('moniteur-1', 'Noah', 'noah', 'monitor', '👨‍🎓', '#7C3AED', 9.55, NULL, true),
  ('moniteur-2', 'Lucas', 'lucas', 'monitor', '👨‍🎓', '#475569', 9.55, NULL, true)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  normalized_name = EXCLUDED.normalized_name,
  role = EXCLUDED.role,
  avatar = EXCLUDED.avatar,
  color = EXCLUDED.color;

-- Moniteurs de permanence (Noah et Lucas)
INSERT INTO public.monitors (id, name, color, bg_light, border, hourly_rate, avatar)
VALUES
  ('moniteur-1', 'Noah', '#7C3AED', '#EFF6FF', '#93C5FD', 9.55, '👨‍🎓'),
  ('moniteur-2', 'Lucas', '#475569', '#ECFDF5', '#6EE7B7', 9.55, '👨‍🎓')
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  color = EXCLUDED.color,
  hourly_rate = EXCLUDED.hourly_rate,
  avatar = EXCLUDED.avatar;

INSERT INTO public.settings (key, value)
VALUES
  ('general', '{"cdiName": "CDI — IUT de Nantes", "currency": "€", "defaultStartTime": "12:30", "defaultEndTime": "13:30", "allowOverlaps": false}')
ON CONFLICT (key) DO NOTHING;

-- Exemples de permanences initiales
INSERT INTO public.shifts (monitor_id, date, start_time, end_time, duration_hours, note, visitors_count)
VALUES
  ('moniteur-1', '2026-09-01', '12:30', '13:30', 1.0, 'Permanence accueil CDI', 18),
  ('moniteur-1', '2026-09-02', '12:30', '13:30', 1.0, 'Permanence accueil CDI', 24),
  ('moniteur-2', '2026-09-03', '12:30', '13:30', 1.0, 'Permanence accueil CDI', 15)
ON CONFLICT DO NOTHING;

-- 7. Sécurité, Fonction Helper & Privilèges Colonnes
-- Vérifie si l'utilisateur JWT courant est une manageuse
CREATE OR REPLACE FUNCTION public.is_cdi_manager()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users
    WHERE auth_user_id = auth.uid()
      AND role = 'manager'
  );
$$;

REVOKE ALL ON FUNCTION public.is_cdi_manager() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_cdi_manager() TO authenticated;

-- Interdiction totale d'accès direct pour anon sur les 5 tables
REVOKE ALL ON public.users, public.monitors, public.shifts, public.settings, public.asf_records FROM anon;

-- Protection stricte de password_hash vis-à-vis de authenticated
REVOKE ALL ON public.users FROM authenticated;
REVOKE SELECT (password_hash) ON public.users FROM anon, authenticated;
GRANT SELECT (id, name, normalized_name, role, avatar, color, hourly_rate, auth_user_id, must_setup_password, created_at, updated_at)
  ON public.users TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.shifts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monitors, public.settings, public.asf_records TO authenticated;

-- 8. Activation stricte de Row Level Security (RLS) sur les 5 tables
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asf_records ENABLE ROW LEVEL SECURITY;

-- Nettoyage des éventuelles anciennes politiques
DROP POLICY IF EXISTS "users_select_authenticated" ON public.users;
DROP POLICY IF EXISTS "monitors_select_authenticated" ON public.monitors;
DROP POLICY IF EXISTS "monitors_insert_manager" ON public.monitors;
DROP POLICY IF EXISTS "monitors_update_manager" ON public.monitors;
DROP POLICY IF EXISTS "monitors_delete_manager" ON public.monitors;
DROP POLICY IF EXISTS "shifts_select_authenticated" ON public.shifts;
DROP POLICY IF EXISTS "shifts_insert_authenticated" ON public.shifts;
DROP POLICY IF EXISTS "shifts_update_authenticated" ON public.shifts;
DROP POLICY IF EXISTS "shifts_delete_authenticated" ON public.shifts;
DROP POLICY IF EXISTS "settings_select_authenticated" ON public.settings;
DROP POLICY IF EXISTS "settings_insert_manager" ON public.settings;
DROP POLICY IF EXISTS "settings_update_manager" ON public.settings;
DROP POLICY IF EXISTS "settings_delete_manager" ON public.settings;
DROP POLICY IF EXISTS "asf_select_authenticated" ON public.asf_records;
DROP POLICY IF EXISTS "asf_insert_manager" ON public.asf_records;
DROP POLICY IF EXISTS "asf_update_manager" ON public.asf_records;
DROP POLICY IF EXISTS "asf_delete_manager" ON public.asf_records;

-- Politiques public.users : lecture pour authenticated uniquement (mutations via Edge Function cdi-auth)
CREATE POLICY "users_select_authenticated"
  ON public.users FOR SELECT
  TO authenticated
  USING (true);

-- Politiques public.monitors : lecture pour authenticated, écriture directe réservée aux manageuses (auto-édition moniteur via Edge Function cdi-auth)
CREATE POLICY "monitors_select_authenticated"
  ON public.monitors FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "monitors_insert_manager"
  ON public.monitors FOR INSERT
  TO authenticated
  WITH CHECK (public.is_cdi_manager());

CREATE POLICY "monitors_update_manager"
  ON public.monitors FOR UPDATE
  TO authenticated
  USING (public.is_cdi_manager())
  WITH CHECK (public.is_cdi_manager());

CREATE POLICY "monitors_delete_manager"
  ON public.monitors FOR DELETE
  TO authenticated
  USING (public.is_cdi_manager());

-- Politiques public.shifts : accès complet pour les utilisateurs authentifiés, aucun accès anon
CREATE POLICY "shifts_select_authenticated"
  ON public.shifts FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "shifts_insert_authenticated"
  ON public.shifts FOR INSERT
  TO authenticated
  WITH CHECK (true);

CREATE POLICY "shifts_update_authenticated"
  ON public.shifts FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE POLICY "shifts_delete_authenticated"
  ON public.shifts FOR DELETE
  TO authenticated
  USING (true);

-- Politiques public.settings : lecture pour authenticated, écriture réservée aux manageuses
CREATE POLICY "settings_select_authenticated"
  ON public.settings FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "settings_insert_manager"
  ON public.settings FOR INSERT
  TO authenticated
  WITH CHECK (public.is_cdi_manager());

CREATE POLICY "settings_update_manager"
  ON public.settings FOR UPDATE
  TO authenticated
  USING (public.is_cdi_manager())
  WITH CHECK (public.is_cdi_manager());

CREATE POLICY "settings_delete_manager"
  ON public.settings FOR DELETE
  TO authenticated
  USING (public.is_cdi_manager());

-- Politiques public.asf_records : lecture pour authenticated, écriture/suppression réservées aux manageuses
CREATE POLICY "asf_select_authenticated"
  ON public.asf_records FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "asf_insert_manager"
  ON public.asf_records FOR INSERT
  TO authenticated
  WITH CHECK (public.is_cdi_manager());

CREATE POLICY "asf_update_manager"
  ON public.asf_records FOR UPDATE
  TO authenticated
  USING (public.is_cdi_manager())
  WITH CHECK (public.is_cdi_manager());

CREATE POLICY "asf_delete_manager"
  ON public.asf_records FOR DELETE
  TO authenticated
  USING (public.is_cdi_manager());

-- 9. Activer le temps réel (Realtime) sur les tables
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.users, public.monitors, public.shifts, public.settings, public.asf_records;
  EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN undefined_object THEN NULL;
  END;
END $$;
