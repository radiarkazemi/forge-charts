import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import {
  AuthGate,
  AuthService,
  migrateLegacyDataIfNeeded,
  SafetyAuthorizationPage,
  type AuthSession,
} from "@/features/auth";
import type { SafetyAuthorizationProfile } from "@/features/auth/safety-profile";
import { LocalStorageAdapter, ScopedStorage } from "@/infrastructure";
import { createAppTheme } from "@/shared/theme/create-app-theme";
import { activeProfile } from "@/application";
import {
  clearSyncCredentials,
  readSyncCredentials,
  storeSyncCredentials,
  DRAWINGS_UPDATED_EVENT,
  SETTINGS_UPDATED_EVENT,
  pullProfileIfNewer,
  syncProfileOnLogin,
  type ProfileSyncCredentials,
} from "@/features/profile-sync";
import { AppThemeProvider } from "./AppThemeProvider";
import { createServices, type Services } from "./container";
import { devAdminUrl, devLandingUrl, isDevSite } from "../dev-site";
import { reportAccountPresence } from "@/features/auth/account-presence";
import { devSignOut, devWhoAmI, readAccessToken } from "@/features/auth/dev-access";
import { isPlaceholderAccountName } from "@/features/profile/account-label";
import { AppShell } from "@/features/layout/AppShell";
import { SubscriptionPage } from "@/features/billing/SubscriptionPage";
import { ServicesProvider } from "./ServicesProvider";

function buildSessionServices(session: AuthSession): Services {
  const raw = new LocalStorageAdapter();
  const auth = new AuthService(raw);
  const scoped = new ScopedStorage(raw, session.userId);
  migrateLegacyDataIfNeeded(auth, raw, scoped, session);
  const services = createServices(undefined, scoped);
  // Keep the in-app profile name in sync with the signed-in account.
  try {
    const snap = services.settings.settings.get();
    const active = activeProfile(snap);
    // The email is the account. Keep a name that was already saved for it;
    // a phone with a different label must not replace the shared one on boot.
    const sessionUser = session.username.trim().toLowerCase();
    const localPart = sessionUser.split("@")[0] ?? "";
    const storedUser = active.username.trim().toLowerCase();
    const belongs = storedUser === sessionUser || (localPart.length > 0 && storedUser === localPart);
    const storedName = active.displayName.trim();
    const sessionName = session.displayName.trim();
    const chosenName = storedName && !isPlaceholderAccountName(storedName) ? storedName : "";
    // A copied Radiar / @iradiar profile must not stay on someone else's account.
    // A name this person already chose is kept, and the username is attached to their email.
    if (!belongs || !storedName || (isPlaceholderAccountName(storedName) && sessionName && storedName.toLowerCase() !== sessionName.toLowerCase())) {
      const displayName = chosenName || sessionName || storedName || "Account";
      services.settings.upsertProfile({
        ...active,
        username: session.username,
        displayName,
        avatarInitial: displayName.slice(0, 1).toUpperCase() || "U",
      });
    }
  } catch {
    /* ignore */
  }
  // Mirror safety profile into scoped storage for profile sync payloads.
  // Safety PII already lives under forge.u.<userId>.* — never copy other accounts here.
  try {
    const safety = auth.getSafetyProfile();
    if (safety) scoped.set("forge.auth.safetyProfile.v1", safety);
  } catch {
    /* ignore */
  }
  return services;
}

function resumeSession(auth: AuthService): AuthSession | null {
  // Sign-out already writes forge.auth.signedOut. Do not treat ?view=login as
  // logout — nginx and bookmarks used to add that query on every /dev/ refresh.
  const session = auth.getSession();
  // Development needs a session the access server issued. Older browser-only
  // sessions end here, once, and the account signs in again.
  if (session && isDevSite() && !readAccessToken()) {
    auth.logout();
    clearSyncCredentials();
    return null;
  }
  return session;
}

function pageView(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("view");
  } catch {
    return null;
  }
}

function clearPageView(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("view")) return;
  url.searchParams.delete("view");
  window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
}

/** Gate the chart behind login/signup + safety authorization. */
export function App() {
  const devSite = useMemo(() => isDevSite(), []);
  const rawStorage = useMemo(() => new LocalStorageAdapter(), []);
  const auth = useMemo(() => new AuthService(rawStorage), [rawStorage]);
  const [session, setSession] = useState<AuthSession | null>(() => {
    const existing = resumeSession(auth);
    if (!existing) return null;
    // Incomplete safety — keep session object but force safety gate below.
    return existing;
  });
  const [needsSafetyBoot, setNeedsSafetyBoot] = useState(() => {
    const existing = resumeSession(auth);
    return Boolean(existing && auth.needsSafety(existing.userId));
  });
  const [view, setView] = useState<string | null>(() => {
    const existing = resumeSession(auth);
    const current = pageView();
    // Keep the chart on refresh even if the URL still says ?view=login.
    if (existing && current === "login") {
      clearPageView();
      return null;
    }
    return current;
  });
  const servicesRef = useRef<Services | null>(null);
  const [services, setServices] = useState<Services | null>(null);
  const [bootDone, setBootDone] = useState(false);
  const gateTheme = useMemo(() => createAppTheme("dark"), []);

  // Pull the account before the chart mounts, so a trendline saved on the
  // computer is already here when the phone opens the same symbol.
  useEffect(() => {
    let cancelled = false;
    let built: Services | null = null;
    const existing = auth.getSession();
    if (existing && !auth.needsSafety(existing.userId)) {
      reportAccountPresence({
        username: existing.username,
        displayName: existing.displayName,
        event: "login",
      });
    }
    if (!existing || auth.needsSafety(existing.userId)) {
      setBootDone(true);
      return;
    }
    // TradingView paints from local layout in ~3s. Do not wait on cloud profile
    // before mounting the widget — the 20s puller applies remote changes after.
    built = buildSessionServices(existing);
    if (cancelled) {
      built.dispose();
      return;
    }
    servicesRef.current = built;
    setServices(built);
    setBootDone(true);
    return () => {
      cancelled = true;
      built?.dispose();
      if (servicesRef.current === built) {
        servicesRef.current = null;
        setServices(null);
      }
    };
  }, [auth]);

  useEffect(() => {
    const current = services;
    if (!current) return;
    let pulling = false;
    const pull = async () => {
      if (pulling || document.visibilityState === "hidden") return;
      const creds = readSyncCredentials();
      if (!creds) return;
      pulling = true;
      try {
        const result = await pullProfileIfNewer(current.storage, creds);
        if (!result.appliedRemote || servicesRef.current !== current) return;
        // Settings need a fresh chart. Drawings can be painted onto the one already open.
        if (result.settingsChanged) {
          window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: { keepChart: true } }));
        }
        else if (result.drawingsChanged) window.dispatchEvent(new CustomEvent(DRAWINGS_UPDATED_EVENT));
      } catch {
        /* offline */
      } finally {
        pulling = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void pull();
    };
    document.addEventListener("visibilitychange", onVisible);
    // The full profile is the saved chart. A timestamp check every 20s is enough
    // for another device; polling the blob every 1.5s was starving the live candles.
    const timer = window.setInterval(() => void pull(), 20_000);
    void pull();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [services, auth]);

  const enter = useCallback(async (next: AuthSession, syncCreds: ProfileSyncCredentials) => {
    storeSyncCredentials(syncCreds, next.username);
    servicesRef.current?.dispose();
    // Paint the chart immediately (TV ~3s). Cloud profile applies after.
    let built = buildSessionServices(next);
    servicesRef.current = built;
    setServices(built);
    setNeedsSafetyBoot(false);
    clearPageView();
    setView(null);
    setSession(next);
    try {
      const result = await syncProfileOnLogin(built.storage, syncCreds);
      if (result.appliedRemote && servicesRef.current === built) {
        built.dispose();
        built = buildSessionServices(next);
        servicesRef.current = built;
        setServices(built);
      }
      const shared = activeProfile(built.settings.settings.get());
      if (!isPlaceholderAccountName(shared.displayName)) {
        const renamed = auth.adoptSharedName(shared.displayName);
        if (renamed) {
          next = renamed;
          setSession(renamed);
        }
      }
    } catch {
      /* offline — local chart still works */
    }
  }, [auth]);

  const completeBootSafety = useCallback(
    async (profile: SafetyAuthorizationProfile) => {
      const current = auth.getSession();
      if (!current) {
        setNeedsSafetyBoot(false);
        setSession(null);
        return;
      }
      const next = auth.saveSafetyProfile(current.userId, profile);
      const creds = readSyncCredentials();
      if (creds) {
        await enter(next, creds);
        return;
      }
      // No password in memory on cold resume — open charts locally; sync resumes on next login.
      servicesRef.current?.dispose();
      const built = buildSessionServices(next);
      servicesRef.current = built;
      setServices(built);
      setNeedsSafetyBoot(false);
      setSession(next);
    },
    [auth, enter],
  );

  const signOut = useCallback(() => {
    if (devSite) devSignOut();
    const dropSession = () => {
      try {
        auth.logout();
      } catch {
        /* storage blocked — React state still leaves the chart */
      }
      try {
        clearSyncCredentials();
      } catch {
        /* ignore */
      }
    };
    dropSession();
    try {
      servicesRef.current?.dispose();
    } catch {
      /* chart teardown must not keep the user signed in */
    }
    servicesRef.current = null;
    setServices(null);
    setNeedsSafetyBoot(false);
    setSession(null);
    if (devSite) {
      const url = new URL(window.location.href);
      url.searchParams.set("view", "login");
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      setView("login");
    }
    // The chart iframe writes the previous session back while its window closes.
    window.setTimeout(dropSession, 0);
    window.setTimeout(dropSession, 400);
    window.setTimeout(dropSession, 1200);
  }, [auth, devSite]);

  // Revoked access and "sign out everyone" reach a chart that is already open.
  useEffect(() => {
    if (!devSite || !session) return;
    const expected = session.username.trim().toLowerCase();
    const check = () => {
      if (document.visibilityState === "hidden") return;
      void devWhoAmI()
        .then((account) => {
          if (!account || account.username !== expected) signOut();
        })
        .catch(() => {
          /* access service unreachable — check again later */
        });
    };
    check();
    const timer = window.setInterval(check, 120_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [devSite, session, signOut]);

  // Design pages are explicit. /dev/ without a session is the chart login, not the landing.
  if (devSite && (view === "landing" || view === "admin")) {
    window.location.replace(view === "admin" ? devAdminUrl() : devLandingUrl());
    return null;
  }

  if (view === "subscribe" && !(needsSafetyBoot && session)) {
    const signedIn = Boolean(session && services);
    const go = (next: string | null) => {
      const url = new URL(window.location.href);
      url.searchParams.delete("view");
      if (next) url.searchParams.set("view", next);
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      setView(next);
    };
    return (
      <ThemeProvider theme={gateTheme}>
        <CssBaseline />
        <SubscriptionPage
          signedIn={signedIn}
          onBack={() => go(signedIn ? null : devSite ? "login" : null)}
          onSignIn={() => go("login")}
        />
      </ThemeProvider>
    );
  }

  if (needsSafetyBoot && session && view !== "login") {
    return (
      <ThemeProvider theme={gateTheme}>
        <CssBaseline />
        <SafetyAuthorizationPage
          username={session.username}
          displayName={session.displayName}
          initial={auth.getSafetyProfile() ?? undefined}
          onComplete={completeBootSafety}
          onBack={() => {
            signOut();
          }}
        />
      </ThemeProvider>
    );
  }

  if (session && !needsSafetyBoot && view !== "login" && !bootDone) {
    return (
      <ThemeProvider theme={gateTheme}>
        <CssBaseline />
      </ThemeProvider>
    );
  }

  if (!session || !services || view === "login") {
    return (
      <ThemeProvider theme={gateTheme}>
        <CssBaseline />
        <AuthGate
          auth={auth}
          onAuthenticated={async (s, creds) => {
            await enter(s, creds);
          }}
        />
      </ThemeProvider>
    );
  }

  return (
    <ServicesProvider services={services}>
      <AppThemeProvider>
        <AppShell
          onSignOut={signOut}
          account={{
            userId: session.userId,
            displayName: session.displayName,
            username: session.username,
            safetyName: auth.getSafetyProfile(session.userId)?.fullName ?? "",
          }}
        />
      </AppThemeProvider>
    </ServicesProvider>
  );
}
