import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase, DatabaseService } from '@/lib/supabase';
import { storeAuthData, getStoredAuthData, clearAuthData, setupTokenRefresh } from '@/lib/auth';
import { lookupUserByIdentifier } from '@/lib/auth';
import { Profile, Database } from '@/lib/types';
import { toast } from 'sonner';

// Result shape of the claim_waitlist_spot RPC — kept loose because the
// Database type doesn't model RPC return payloads.
export interface WaitlistClaimResult {
  claimed: boolean;
  already_claimed?: boolean;
  role_interest?: string;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  waitlistClaim: WaitlistClaimResult | null;
  signUp: (email: string, password: string, userData: { full_name: string; role: string; [key: string]: unknown }) => Promise<{ data: { user: User | null; session: Session | null } | null; error: { message: string } | null }>;
  signIn: (email: string, password: string) => Promise<{ data: { user: User | null; session: Session | null } | null; error: { message: string } | null }>;
  signOut: () => Promise<{ error: { message: string } | null }>;
  updateProfile: (updates: Partial<Database['public']['Tables']['profiles']['Update']>) => Promise<{ data?: unknown; error: string | null }>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true); 
  const [refreshInterval, setRefreshInterval] = useState<number | null>(null);
  const [waitlistClaim, setWaitlistClaim] = useState<WaitlistClaimResult | null>(null);
  // One claim attempt per user per page load — the RPC is idempotent but
  // there's no reason to call it on every profile refresh.
  const claimAttemptedFor = React.useRef<Set<string>>(new Set());

  useEffect(() => {
    let mounted = true;

    const getInitialSession = async () => {
      try {
        // First try to restore from localStorage for immediate UI update
        const { accessToken, user: storedUser, profile: storedProfile } = getStoredAuthData();
        
        if (accessToken && storedUser && mounted) {
          setUser(storedUser as User);
          if (storedProfile) {
            setProfile(storedProfile as Profile);
          }
        }
        
        // Then validate with Supabase — bound the wait so a stalled refresh-token
        // exchange can't leave users on "Loading Flexzora…" forever
        const sessionResult = await Promise.race([
          supabase.auth.getSession(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
        ]);
        if (!mounted) return;
        if (!sessionResult) {
          // Timed out — the client's refresh may still land via
          // onAuthStateChange (a cold Supabase can take >8s to wake).
          // Do NOT clear auth here: wiping a valid-but-slow session is
          // what bounced deep links /auth → /dashboard. Stop spinning
          // and let the auth event deliver the session when it arrives.
          setLoading(false);
          return;
        }
        const { data: { session: supabaseSession }, error } = sessionResult;
        
        if (!mounted) return;
        
        if (error) {
          console.error('Error getting session:', error);
          setLoading(false);
          return;
        }
        
        setSession(supabaseSession);
        setUser(supabaseSession?.user ?? null);
        
        if (supabaseSession?.user) {
          // Store the session data
          storeAuthData(supabaseSession, supabaseSession.user, null);
          
          // Set up token refresh
          const interval = setupTokenRefresh();
          setRefreshInterval(interval as unknown as number);
          
          await fetchProfile(supabaseSession.user.id);
        } else {
          setLoading(false);
        }
      } catch (error) {
        console.error('Error in getInitialSession:', error);
        if (mounted) {
          setLoading(false);
        }
      }
    };

    getInitialSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!mounted) return;
      
      console.log('Auth state changed:', event, session?.user?.email);
      setSession(session);
      setUser(session?.user ?? null);

      // Store or clear auth data based on session state
      if (session?.user) {
        storeAuthData(session, session.user, profile);
      } else {
        clearAuthData();
      }
      
      if (session?.user) {
        await fetchProfile(session.user.id);
      } else {
        setProfile(null);
        setLoading(false);
      }
    });

    return () => {
      mounted = false;
      
      // Clear refresh interval on unmount
      if (refreshInterval) {
        clearInterval(refreshInterval);
      }
      
      subscription.unsubscribe();
    };
  }, []);

  const fetchProfile = async (userId: string) => {
    try {
      let profileData = null;
      let error = null;

      try {
        // First try to get existing profile — bound the wait so a stalled
        // query can't leave users on the loading screen forever
        const result = await Promise.race([
          DatabaseService.getProfile(userId),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
        ]);
        if (!result) {
          console.warn('Profile fetch timed out; continuing without profile');
          setLoading(false);
          return;
        }
        profileData = result.data;
        error = result.error;
        
        // If profile doesn't exist, try to create it
        if (!profileData && !error) {
          console.log('Profile not found, attempting to create...');
          // Bound this too — an unbounded RPC here is the other path to
          // an infinite splash spinner for brand-new OAuth signups.
          const createResult = await Promise.race([
            DatabaseService.getOrCreateProfile(userId),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
          ]);
          profileData = createResult?.data ?? null;
          error = createResult?.error ?? null;
        }
      } catch {
        console.log('Profile not found, will create one on first update');
        // Profile doesn't exist yet, that's okay for new users
      }

      if (error && !error.includes('not found')) {
        console.error('Error fetching profile:', error);
        setLoading(false);
        return;
      }

      setProfile(profileData);
    } catch (error) {
      console.error('Error fetching profile:', error);
    } finally {
      setLoading(false);
    }
  };

  const refreshProfile = async () => {
    if (!user) return;
    
    await fetchProfile(user.id);
  };

  // Waitlist claim: when a signed-in user's CONFIRMED email matches a
  // verified waitlist row, claim_waitlist_spot() links the row to their
  // profile and prefills empty profile fields. Runs silently for accounts
  // with no waitlist row ({claimed:false}) — the RPC never reveals
  // waitlist membership beyond the caller's own email.
  useEffect(() => {
    if (!user?.email_confirmed_at) return;
    if (claimAttemptedFor.current.has(user.id)) return;
    claimAttemptedFor.current.add(user.id);

    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await supabase.rpc('claim_waitlist_spot');
        if (cancelled || error || !data) return;
        const result = data as WaitlistClaimResult;
        setWaitlistClaim(result);
        if (result.claimed && !result.already_claimed) {
          toast.success('Founding crew spot claimed', {
            description: 'Your waitlist details carried over to your new account.',
          });
          // The claim may have prefilled phone/location/day_rate — refetch
          // so the UI reflects them immediately.
          await fetchProfile(user.id);
        }
      } catch (err) {
        // Claim failure must never block sign-in — log and move on.
        console.warn('Waitlist claim check failed:', err);
      }
    })();
    return () => { cancelled = true; };
    // fetchProfile is recreated each render; the claimAttemptedFor ref makes
    // repeat runs harmless, so [user] alone is the right dependency here.
  }, [user]);

  const signUp = async (email: string, password: string, userData: { full_name: string; role: string; [key: string]: unknown }) => {
    try {
      // Validate input data
      if (!userData.full_name || !userData.role) {
        return { 
          data: null, 
          error: { message: 'Full name and role are required' }
        };
      }

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: userData,
        },
      });

      if (error) {
        console.error('Supabase signup error:', error);
        return { data: null, error: { message: error instanceof Error ? error.message : 'Unknown error' } };
      }

      // If user was created but not confirmed, that's still success
      if (data.user && !data.user.email_confirmed_at) {
        console.log('User created successfully, email confirmation may be required');
      }

      // Try to fetch/create the profile after successful signup
      if (data.user) {
        try {
          await fetchProfile(data.user.id);
        } catch (profileError) {
          console.warn('Profile creation delayed, will retry on next login:', profileError);
        }
      }

      return { data, error: null };
    } catch (error) {
      console.error('Error in signUp:', error);
      return { data: null, error: { message: error instanceof Error ? error.message : 'Unknown error' } };
    }
  };

  const signIn = async (email: string, password: string) => {
    try {
      // Look up user by username or email
      const { email: userEmail, error: lookupError } = await lookupUserByIdentifier(email);
      
      if (lookupError) {
        console.error('User lookup error:', lookupError);
        return { 
          data: null, 
          error: { message: lookupError }
        };
      }
      
      if (!userEmail) {
        return { data: null, error: { message: 'User not found' } };
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: userEmail, // Use the looked-up email
        password,
      });

      if (error) {
        console.error('Supabase signin error:', error);
        return { data: null, error: { message: error.message } };
      }

      // Profile will be fetched automatically via onAuthStateChange

      return { data, error: null };
    } catch (error) {
      console.error('Error in signIn:', error);
      return { data: null, error: { message: error instanceof Error ? error.message : 'Unknown error' } };
    }
  };

  const signOut = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      
      if (error) {
        throw error;
      }
      
      // Clear auth data from storage
      clearAuthData();
      
      // Clear refresh interval
      if (refreshInterval) {
        clearInterval(refreshInterval);
      }

      return { error: null };
    } catch (error) {
      console.error('Error in signOut:', error);
      return { error: { message: error instanceof Error ? error.message : 'Unknown error' } };
    }
  };

  const updateProfile = async (updates: Partial<Database['public']['Tables']['profiles']['Update']>) => {
    if (!user) return { error: 'No user logged in' };

    try {
      const { data, error } = await DatabaseService.updateProfile(user.id, updates);

      if (error) {
        throw new Error(error);
      }

      if (data) {
        setProfile(data);
        
        // Update stored profile data
        if (user) {
          const currentSession = await supabase.auth.getSession();
          if (currentSession.data.session) {
            storeAuthData(currentSession.data.session, user, data);
          }
        }
      }
      
      // Update stored profile data
      if (user && data) {
        const currentSession = await supabase.auth.getSession();
        if (currentSession.data.session) {
          storeAuthData(currentSession.data.session, user, data);
        }
      }

      return { data, error: null };
    } catch (error) {
      console.error('Error updating profile:', error);
      return { data: null, error: (error as Error).message };
    }
  };

  const value = {
    user,
    session,
    profile,
    loading,
    waitlistClaim,
    signUp,
    signIn,
    signOut,
    updateProfile,
    refreshProfile,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};