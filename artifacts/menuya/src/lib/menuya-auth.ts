import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export type MenuyaAuthContext = {
  session: Session;
  user: User;
  profile: { id: string; full_name: string | null; phone: string | null } | null;
  memberships: Array<{
    business_id: string;
    role: string;
    status: string;
    businesses: {
      id: string;
      name: string;
      slug: string;
      business_type: string;
      status: string;
      is_published: boolean;
    } | null;
  }>;
  isPlatformAdmin: boolean;
};

function ensureConfigured() {
  if (!isSupabaseConfigured) {
    throw new Error('Falta configurar la conexión de Supabase en las variables de entorno.');
  }
}


function isInvalidRefreshToken(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: string; message?: string };
  return candidate.code === 'refresh_token_not_found'
    || /invalid refresh token|refresh token not found/i.test(candidate.message || '');
}

/**
 * A refresh token can become invalid after storage is restored from an old
 * browser session or another tab has rotated the token. Clear only this
 * browser's local Supabase session so the user can sign in again.
 */
async function getSessionSafely(): Promise<Session | null> {
  const { data, error } = await supabase.auth.getSession();
  if (!error) return data.session;
  if (!isInvalidRefreshToken(error)) throw error;

  const { error: clearError } = await supabase.auth.signOut({ scope: 'local' });
  if (clearError) {
    console.warn('MENUYA: no se pudo limpiar la sesión local inválida.', clearError);
  }
  return null;
}

export async function signInWithEmail(email: string, password: string) {
  ensureConfigured();
  let { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error && isInvalidRefreshToken(error)) {
    const { error: clearError } = await supabase.auth.signOut({ scope: 'local' });
    if (clearError) console.warn('MENUYA: no se pudo limpiar la sesión local antes de reintentar el acceso.', clearError);
    ({ data, error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    }));
  }
  if (error) throw error;
  return data;
}

export async function signUpWithEmail(input: {
  email: string;
  password: string;
  fullName: string;
  phone: string;
  businessName: string;
  businessType: string;
  businessCity: string;
  businessDepartment: string;
  privacyPolicyVersion: string;
  privacyConsentAt: string;
  termsVersion: string;
  referralCode?: string;
}) {
  ensureConfigured();
  const { data, error } = await supabase.auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      emailRedirectTo: `${window.location.origin}/?email_confirmed=1`,
      data: {
        full_name: input.fullName.trim(),
        phone: input.phone.trim(),
        business_name: input.businessName.trim(),
        business_type: input.businessType.trim(),
        business_city: input.businessCity.trim(),
        business_department: input.businessDepartment.trim(),
        privacy_policy_version: input.privacyPolicyVersion,
        privacy_consent_at: input.privacyConsentAt,
        terms_version: input.termsVersion,
        referral_code: input.referralCode?.trim().toUpperCase() || null,
      },
    },
  });
  if (error) throw error;
  return data;
}

export async function sendPasswordRecovery(email: string) {
  ensureConfigured();
  const { error } = await supabase.auth.resetPasswordForEmail(
    email.trim().toLowerCase(),
    { redirectTo: `${window.location.origin}/reset-password` },
  );
  if (error) throw error;
}

export async function signOut() {
  ensureConfigured();
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function getAuthContext(): Promise<MenuyaAuthContext | null> {
  ensureConfigured();
  const session = await getSessionSafely();
  if (!session?.user) return null;

  const userId = session.user.id;
  const [profileResult, membershipResult, adminResult] = await Promise.all([
    supabase.from('profiles').select('id, full_name, phone').eq('id', userId).maybeSingle(),
    supabase
      .from('business_memberships')
      .select('business_id, role, status, businesses(id, name, slug, business_type, status, is_published)')
      .eq('user_id', userId)
      .eq('status', 'active'),
    supabase.from('platform_admins').select('user_id').eq('user_id', userId).maybeSingle(),
  ]);

  if (profileResult.error) throw profileResult.error;
  if (membershipResult.error) throw membershipResult.error;
  if (adminResult.error) throw adminResult.error;

  return {
    session,
    user: session.user,
    profile: profileResult.data,
    memberships: (membershipResult.data || []) as unknown as MenuyaAuthContext['memberships'],
    isPlatformAdmin: Boolean(adminResult.data),
  };
}

export function subscribeToAuthChanges(
  callback: (session: Session | null) => void,
) {
  ensureConfigured();
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    callback(session);
  });
  return () => data.subscription.unsubscribe();
}

export async function ensureBusinessForCurrentUser(): Promise<MenuyaAuthContext | null> {
  const context = await getAuthContext();
  if (!context) return null;
  if (context.memberships.length > 0 || context.isPlatformAdmin) return context;

  const metadata = context.user.user_metadata || {};
  const businessName = String(metadata.business_name || '').trim();
  const businessType = String(metadata.business_type || '').trim();
  const businessCity = String(metadata.business_city || '').trim();
  const businessDepartment = String(metadata.business_department || '').trim();
  const phone = String(metadata.phone || '').trim();
  if (!businessName || !businessType || !businessCity || !businessDepartment) return context;

  const slugBase = businessName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42) || 'mi-comercio';
  const slug = `${slugBase}-${context.user.id.slice(0, 6)}`;
  const { error: registrationError } = await supabase.rpc('register_business', {
    p_name: businessName,
    p_slug: slug,
    p_business_type: businessType,
    p_phone: phone || null,
    p_email: context.user.email || null,
    p_referral_code: String(metadata.referral_code || '').trim().toUpperCase() || null,
  });

  // A network interruption or a parallel first-login request can report an
  // error after the database has already created the membership. Re-read the
  // authenticated context before deciding that sign-in itself has failed.
  if (registrationError) {
    const recoveredContext = await getAuthContext();
    if (!recoveredContext || recoveredContext.memberships.length === 0) {
      throw registrationError;
    }
    return recoveredContext;
  }

  // The account and its business membership are already valid at this point.
  // Location metadata is secondary: a failure here must not leave the user on
  // the login screen after Supabase has authenticated them. The location can
  // be completed later from the business settings.
  const { error: locationError } = await supabase.rpc(
    'set_business_location_for_current_user',
    { p_city: businessCity, p_department: businessDepartment },
  );
  if (locationError) {
    console.warn('MENUYA: el comercio quedó creado; la ubicación se completará desde Ajustes.', locationError);
  }

  return getAuthContext();
}

export async function preparePasswordRecovery(): Promise<boolean> {
  ensureConfigured();
  const currentSession = await getSessionSafely();
  if (currentSession) return true;

  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const tokenHash = url.searchParams.get('token_hash');
  const type = url.searchParams.get('type');
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const accessToken = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');

  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) throw error;
    if (data.session) return true;
  }
  if (tokenHash && type === 'recovery') {
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
    if (error) throw error;
    if (data.session) return true;
  }
  if (accessToken && refreshToken) {
    const { data, error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    if (error) throw error;
    if (data.session) return true;
  }
  return Boolean(await getSessionSafely());
}

export async function updatePassword(password: string) {
  ensureConfigured();
  const session = await getSessionSafely();
  if (!session) {
    throw new Error('El enlace de recuperación no inició sesión. Solicita un correo nuevo y abre el enlace completo.');
  }
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

export { isSupabaseConfigured };
