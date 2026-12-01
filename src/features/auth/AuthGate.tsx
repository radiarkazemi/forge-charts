import { useState, type ChangeEvent, type FormEvent } from "react";
import Box from "@mui/material/Box";
import { isDevSite } from "@/dev-site";
import { DevAccessError, devSignIn } from "./dev-access";
import { ForgeLoginPicture } from "./ForgeLoginPicture";
import {
  clearSyncCredentials,
  deriveAccountKey,
  deriveSyncKey,
  type ProfileSyncCredentials,
} from "@/features/profile-sync";
import type { AuthService, AuthSession, PendingSignup } from "./auth-service";
import { verifyGoogleIdToken } from "./google-sign-in";
import { SafetyAuthorizationPage } from "./SafetyAuthorizationPage";
import type { SafetyAuthorizationProfile } from "./safety-profile";

interface AuthGateProps {
  readonly auth: AuthService;
  /** Must resolve only after chart services are ready — keeps the form busy. */
  readonly onAuthenticated: (
    session: AuthSession,
    syncCreds: ProfileSyncCredentials,
  ) => void | Promise<void>;
}

type Mode = "login" | "signup";
type Phase = "credentials" | "safety";

/** Full-screen gate — chart never mounts until a valid session + safety profile exist. */
export function AuthGate({ auth, onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<Mode>("login");
  const [phase, setPhase] = useState<Phase>("credentials");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingSignup, setPendingSignup] = useState<PendingSignup | null>(null);
  const [pendingLogin, setPendingLogin] = useState<{
    session: AuthSession;
    password: string;
  } | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const dev = isDevSite();

  const finishAuth = async (session: AuthSession, plainPassword: string) => {
    const syncCreds: ProfileSyncCredentials = {
      accountKey: await deriveAccountKey(session.username),
      syncKey: await deriveSyncKey(session.username, plainPassword),
    };
    await onAuthenticated(session, syncCreds);
  };

  const signInDev = async (inviteCode?: string): Promise<AuthSession> => {
    const account = await devSignIn({
      username,
      password,
      invite: inviteCode?.trim() || undefined,
      displayName: displayName || undefined,
    });
    return auth.loginVerified(account.username, password, account.displayName);
  };

  const submitCredentials = async (e: FormEvent, inviteCode?: string) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      // Drop any previous account’s sync keys before touching a new identity.
      clearSyncCredentials();
      if (dev && mode === "signup") {
        throw new Error("Development is for accounts the owner granted. Sign up at forgechart.ir/chart/.");
      }
      if (mode === "signup") {
        if (password !== confirm) throw new Error("Passwords do not match.");
        const pending = await auth.beginSignUp({
          username,
          password,
          displayName: displayName || undefined,
        });
        setPendingSignup(pending);
        setPendingLogin(null);
        setPhase("safety");
        setBusy(false);
        return;
      }

      const session = dev ? await signInDev(inviteCode) : await auth.login(username, password);
      setInvite(null);
      if (auth.needsSafety()) {
        setPendingLogin({ session, password });
        setPendingSignup(null);
        setPhase("safety");
        setBusy(false);
        return;
      }
      await finishAuth(session, password);
      // stay busy — App unmounts this gate when session is ready
    } catch (err) {
      if (err instanceof DevAccessError && (err.code === "invite_required" || err.code === "invite_invalid")) {
        setInvite((prev) => prev ?? "");
      }
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  };

  const submitGoogle = async (idToken: string) => {
    setError(null);
    if (dev) {
      setError("Development sign-in uses your email and password.");
      return;
    }
    setBusy(true);
    try {
      clearSyncCredentials();
      const profile = await verifyGoogleIdToken(idToken);
      const result = auth.signInWithGoogle(profile);
      if (result.kind === "pending") {
        setPendingSignup(result.pending);
        setPendingLogin(null);
        setUsername(result.pending.username);
        setDisplayName(result.pending.displayName);
        setPhase("safety");
        setBusy(false);
        return;
      }
      if (auth.needsSafety(result.session.userId)) {
        setPendingLogin({ session: result.session, password: result.syncSecret });
        setPendingSignup(null);
        setPhase("safety");
        setBusy(false);
        return;
      }
      await finishAuth(result.session, result.syncSecret);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  };

  const completeSafety = async (profile: SafetyAuthorizationProfile) => {
    setError(null);
    setBusy(true);
    try {
      if (pendingSignup) {
        const session = await auth.completeSignup(pendingSignup, profile);
        await finishAuth(session, pendingSignup.password);
        return;
      }
      if (pendingLogin) {
        const session = auth.saveSafetyProfile(pendingLogin.session.userId, profile);
        await finishAuth(session, pendingLogin.password);
        return;
      }
      throw new Error("Signup expired. Please start again.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
      throw err instanceof Error ? err : new Error("Something went wrong.");
    }
  };

  if (phase === "safety") {
    const name = pendingSignup?.username || pendingLogin?.session.username || username;
    const label = pendingSignup?.displayName || pendingLogin?.session.displayName || displayName;
    return (
      <SafetyAuthorizationPage
        username={name}
        displayName={label}
        initial={pendingLogin ? auth.getSafetyProfile() ?? undefined : undefined}
        onComplete={completeSafety}
        onBack={
          pendingSignup
            ? undefined
            : () => {
                setPhase("credentials");
                setPendingLogin(null);
                setError(null);
                auth.logout();
              }
        }
      />
    );
  }

  const login = (
    <ForgeLoginPicture
      mode={mode}
      username={username}
      password={password}
      confirm={confirm}
      displayName={displayName}
      error={error}
      busy={busy}
      onMode={(next) => {
        setMode(next);
        setError(null);
      }}
      onUsername={setUsername}
      onPassword={setPassword}
      onConfirm={setConfirm}
      onDisplayName={setDisplayName}
      onSubmit={(e) => void submitCredentials(e)}
      onGoogleCredential={(idToken) => void submitGoogle(idToken)}
    />
  );
  if (invite === null) return login;
  return (
    <>
      {login}
      <Box
        component="form"
        onSubmit={(e: FormEvent) => void submitCredentials(e, invite)}
        sx={{ position: "fixed", inset: 0, zIndex: 20, display: "flex", alignItems: "center", justifyContent: "center", bgcolor: "rgba(5,4,3,0.72)" }}
      >
        <Box sx={{ width: "min(380px, 92vw)", p: 2.5, borderRadius: "14px", bgcolor: "#14110d", border: "1px solid rgba(226,176,90,0.6)", color: "#f4efe6", fontFamily: "inherit" }}>
          <Box sx={{ fontWeight: 700, fontSize: 17, mb: 0.75 }}>First development sign-in</Box>
          <Box sx={{ fontSize: 13.5, color: "#c9c2b6", mb: 1.5, lineHeight: 1.5 }}>
            Enter the invite code the owner gave you. The password you typed becomes your development password.
          </Box>
          <Box
            component="input"
            autoFocus
            aria-label="Invite code"
            placeholder="Invite code"
            value={invite}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setInvite(e.target.value)}
            sx={{ width: "100%", boxSizing: "border-box", px: 1.25, py: 1, borderRadius: "8px", border: "1px solid #5a4a32", bgcolor: "#0b0a08", color: "#f4efe6", font: "inherit", fontSize: 15, letterSpacing: "0.12em", textTransform: "uppercase" }}
          />
          {error ? <Box sx={{ color: "#ffb4b4", fontSize: 13, mt: 1 }}>{error}</Box> : null}
          <Box sx={{ display: "flex", gap: 1, mt: 1.75, justifyContent: "flex-end" }}>
            <Box
              component="button"
              type="button"
              onClick={() => { setInvite(null); setError(null); }}
              sx={{ px: 1.5, py: 0.75, borderRadius: "8px", border: "1px solid #5a4a32", bgcolor: "transparent", color: "#c9c2b6", font: "inherit", cursor: "pointer" }}
            >
              Cancel
            </Box>
            <Box
              component="button"
              type="submit"
              disabled={busy || !invite.trim()}
              sx={{ px: 1.75, py: 0.75, borderRadius: "8px", border: "none", bgcolor: "#f0b03a", color: "#1a1208", fontWeight: 700, font: "inherit", cursor: busy ? "progress" : "pointer" }}
            >
              {busy ? "…" : "Continue"}
            </Box>
          </Box>
        </Box>
      </Box>
    </>
  );
}
