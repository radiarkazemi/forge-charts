import Box from "@mui/material/Box";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";
import { useEffect, useState } from "react";
import { useServices } from "@/app/use-services";
import { AlertToaster } from "@/features/alerts/AlertToaster";
import { CreateAlertDialog } from "@/features/alerts/CreateAlertDialog";
import { ChartWorkspace } from "@/features/chart/ChartWorkspace";
import { IndicatorsDialog } from "@/features/chart/IndicatorsDialog";
import { SymbolSearchDialog } from "@/features/chart/SymbolSearchDialog";
import { ProfileDialog } from "@/features/profile/ProfileDialog";
import { ProfileMenu } from "@/features/profile/ProfileMenu";
import { activeProfile } from "@/application";
import { useStore } from "@/shared/hooks/useStore";
import { RAIL_WIDTH } from "./mobile-chrome";
import { SidePanel } from "./SidePanel";
import { SideRail } from "./SideRail";
import { SubscriptionPage } from "@/features/billing/SubscriptionPage";
import { devAdminUrl } from "@/dev-site";
import type { SignedInAccount } from "@/features/profile/account-label";

interface AppShellProps {
  readonly onSignOut: () => void;
  readonly account: SignedInAccount;
}

interface ProfileAnchorRect {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

/**
 * Chart shell matching TradingView Supercharts.
 * Phone and desktop share the chart’s own top and bottom bars.
 */
export function AppShell({ onSignOut, account }: AppShellProps) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const { settings, chart, alerts } = useServices();
  const sidePanel = useStore(settings.settings, (s) => s.sidePanel);
  const appTheme = useStore(settings.settings, (s) => s.theme);
  const language = useStore(settings.settings, (s) => s.language);
  const settingsSnap = useStore(settings.settings, (s) => s);
  const profile = activeProfile(settingsSnap);
  const symbol = useStore(chart.state, (s) => s.symbol);
  const alertCount = useStore(alerts.alerts, (list) => list.filter((a) => a.status === "active").length);
  const [alertDialogOpen, setAlertDialogOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [symbolSearchOpen, setSymbolSearchOpen] = useState(false);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [profileMenuPos, setProfileMenuPos] = useState<ProfileAnchorRect | null>(null);
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  useEffect(() => {
    // One brand token. "Forge Charts" is what Chrome translated into جعل نمودارها.
    const brand = language === "fa" ? "فورج چارت" : "ForgeChart";
    document.title = `${symbol} — ${brand}`;
  }, [symbol, language]);

  useEffect(() => {
    // Keep chart chrome LTR (TradingView); menus/dialogs set their own `dir`.
    document.documentElement.lang = language === "fa" ? "fa" : "en";
  }, [language]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<Partial<ProfileAnchorRect>>).detail;
      if (
        detail &&
        typeof detail.top === "number" &&
        typeof detail.left === "number" &&
        typeof detail.bottom === "number" &&
        typeof detail.right === "number"
      ) {
        setProfileMenuPos({
          top: detail.top,
          left: detail.left,
          bottom: detail.bottom,
          right: detail.right,
        });
        return;
      }
      setProfileMenuPos({ top: 8, left: 12, bottom: 40, right: 44 });
    };
    window.addEventListener("forge:open-profile-menu", onOpen);
    return () => window.removeEventListener("forge:open-profile-menu", onOpen);
  }, []);

  useEffect(() => {
    const onOpen = () => setSymbolSearchOpen(true);
    window.addEventListener("forge:open-symbol-search", onOpen);
    return () => window.removeEventListener("forge:open-symbol-search", onOpen);
  }, []);

  // Indicators UI is painted inside the chart iframe overlay (see
  // indicators-intercept.ts). Keep the React dialog closed to avoid a second
  // empty/white shell in the parent page.
  useEffect(() => {
    const onOpen = () => setIndicatorsOpen(false);
    window.addEventListener("forge:open-indicators", onOpen);
    return () => window.removeEventListener("forge:open-indicators", onOpen);
  }, []);

  const openAlertDialog = () => setAlertDialogOpen(true);
  const openProfileMenu = () =>
    setProfileMenuPos({ top: 8, left: 12, bottom: 40, right: 44 });

  const overlayPanel = isMobile && sidePanel ? sidePanel : null;
  const desktopSideDock = !isMobile && sidePanel && sidePanel !== "pine" ? sidePanel : null;
  const desktopPine = !isMobile && sidePanel === "pine";

  return (
    <Box
      sx={{
        height: { xs: "100dvh", md: "100%" },
        maxHeight: { xs: "100dvh", md: "none" },
        display: "flex",
        flexDirection: "column",
        bgcolor: "background.default",
        overflow: "hidden",
      }}
    >
      <Box component="main" sx={{ flex: 1, display: "flex", minHeight: 0, minWidth: 0, position: "relative" }}>
        <Box
          sx={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
            // Keep the price scale clear of the rail. The rail is pinned to the
            // viewport edge so a wide chart cannot push it off-screen.
            mr: isMobile ? 0 : `${RAIL_WIDTH}px`,
          }}
        >
          <Box sx={{ flex: 1, display: "flex", minWidth: 0, minHeight: 0, position: "relative" }}>
            <ChartWorkspace onCreateAlert={openAlertDialog} onOpenProfile={openProfileMenu} />
            {desktopSideDock ? (
              <SidePanel
                panel={desktopSideDock}
                onClose={() => settings.setSidePanel(null)}
                onCreateAlert={openAlertDialog}
                onOpenObjectTree={() => chart.openObjectTree()}
                onRunPine={(code) => chart.runPineDraft(code)}
              />
            ) : null}
            {overlayPanel ? (
              <>
                <Box
                  onClick={() => settings.setSidePanel(null)}
                  sx={{
                    position: "absolute",
                    inset: 0,
                    bgcolor: "rgba(0,0,0,0.5)",
                    zIndex: 19,
                  }}
                />
                <SidePanel
                  panel={overlayPanel}
                  onClose={() => settings.setSidePanel(null)}
                  onCreateAlert={openAlertDialog}
                  onOpenObjectTree={() => chart.openObjectTree()}
                  onRunPine={(code) => chart.runPineDraft(code)}
                  overlay
                  overlayRight={0}
                />
              </>
            ) : null}
          </Box>
        </Box>

        {desktopPine ? (
          <Box
            sx={{
              width: { md: "min(48vw, 640px)" },
              flexShrink: 0,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              zIndex: 18,
            }}
          >
            <SidePanel
              panel="pine"
              onClose={() => settings.setSidePanel(null)}
              onCreateAlert={openAlertDialog}
              onOpenObjectTree={() => chart.openObjectTree()}
              onRunPine={(code) => chart.runPineDraft(code)}
            />
          </Box>
        ) : null}

        {!isMobile ? (
          <Box
            sx={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              width: RAIL_WIDTH,
              zIndex: 40,
              display: "flex",
            }}
          >
            <SideRail
              active={sidePanel}
              onToggle={(id) => settings.toggleSidePanel(id)}
              onOpenObjectTree={() => chart.openObjectTree()}
              onOpenPine={() => settings.toggleSidePanel("pine")}
            />
          </Box>
        ) : null}
      </Box>
      <CreateAlertDialog open={alertDialogOpen} onClose={() => setAlertDialogOpen(false)} />
      <ProfileDialog open={profileOpen} onClose={() => setProfileOpen(false)} />
      <SymbolSearchDialog open={symbolSearchOpen} onClose={() => setSymbolSearchOpen(false)} />
      <IndicatorsDialog open={indicatorsOpen} onClose={() => setIndicatorsOpen(false)} />
      <ProfileMenu
        anchorPosition={
          profileMenuPos
            ? { top: profileMenuPos.bottom, left: profileMenuPos.left }
            : null
        }
        open={Boolean(profileMenuPos)}
        onClose={() => setProfileMenuPos(null)}
        profile={profile}
        account={account}
        darkTheme={appTheme === "dark"}
        language={language}
        onToggleTheme={() => settings.toggleTheme()}
        onCycleLanguage={() => settings.cycleLanguage()}
        onOpenProfile={() => {
          setProfileMenuPos(null);
          setProfileOpen(true);
        }}
        onOpenSubscription={() => {
          setProfileMenuPos(null);
          setSubscribeOpen(true);
        }}
        onOpenAdmin={() => {
          setProfileMenuPos(null);
          window.location.assign(devAdminUrl());
        }}
        onSignOut={onSignOut}
        alertCount={alertCount}
        onOpenWatchlist={isMobile ? () => settings.toggleSidePanel("watchlist") : undefined}
        onOpenAlerts={isMobile ? () => settings.toggleSidePanel("alerts") : undefined}
        onOpenIndicators={isMobile ? () => chart.openIndicators() : undefined}
        onOpenChartSettings={isMobile ? () => chart.openChartProperties() : undefined}
      />
      <AlertToaster />
      {subscribeOpen ? (
        <SubscriptionPage
          signedIn
          onBack={() => setSubscribeOpen(false)}
          onSignIn={() => setSubscribeOpen(false)}
        />
      ) : null}
    </Box>
  );
}
