// @ts-nocheck
import React, { useCallback, useEffect, useState } from "react";
import { Linking, Platform, SafeAreaView, StatusBar, Text, View } from "react-native";
import { api, session } from "./api";
import { ensurePermission, stopTracking, clearBuffer } from "./location";
import { sendAction, clearQueue } from "./actionQueue";
import { SignInScreen } from "./screens/SignInScreen";
import { HomeScreen } from "./screens/HomeScreen";
import DeliveryScreen from "./screens/DeliveryScreen";
import EarningsScreen from "./screens/EarningsScreen";
import CashScreen from "./screens/CashScreen";
import ProfileScreen from "./screens/ProfileScreen";
import { ToastProvider } from "./ui-redesign";
import { c } from "./theme-redesign";

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [screen, setScreen] = useState<"home" | "deliveries" | "earnings" | "cash" | "profile" | "delivery">("home");
  const [deliveryId, setDeliveryId] = useState<string | undefined>();
  const [offer, setOffer] = useState<any>(null);

  useEffect(() => {
    session.get().then((v) => { setAuthed(!!v); });
  }, []);

  const onSignIn = useCallback(() => {
    setScreen("home");
    setAuthed(true);
  }, []);

  const onSessionRestored = useCallback((state: any) => {
    setAuthed(true);
    if (state.offer) setOffer(state.offer);
    if (state.activeOrder) {
      setScreen("delivery");
      setDeliveryId(state.activeOrder.id);
    }
  }, []);

  const onSignOut = useCallback(async () => {
    await stopTracking().catch(() => {});
    await clearBuffer().catch(() => {});
    await clearQueue().catch(() => {});
    await session.clear();
    setScreen("home");
    setAuthed(false);
    setDeliveryId(undefined);
    setOffer(null);
  }, []);

  const openDelivery = useCallback((id: string) => {
    setScreen("delivery");
    setDeliveryId(id);
  }, []);

  const openCash = useCallback(() => {
    setScreen("cash");
  }, []);

  const backToHome = useCallback(() => {
    setScreen("home");
    setDeliveryId(undefined);
  }, []);

  const handleToggle = useCallback(async (on: boolean) => {
    if (on && Platform.OS !== "web") {
      if ((await ensurePermission()) !== "granted") return;
    }
    await api("/rider/availability", { body: { status: on ? "AVAILABLE" : "OFFLINE" } });
  }, []);

  // Expose callbacks for SignInScreen
  (globalThis as any).__onSignIn = onSignIn;
  (globalThis as any).__onSessionRestored = onSessionRestored;

  if (authed === null) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.canvas }}>
        <StatusBar barStyle="dark-content" backgroundColor={c.canvas} />
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
          <Text style={{ fontSize: 14, color: c.inkSoft }}>Loading…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!authed) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.canvas }}>
        <StatusBar barStyle="dark-content" backgroundColor={c.canvas} />
        <SignInScreen />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.canvas }}>
      <StatusBar barStyle="dark-content" backgroundColor={c.canvas} />
      <ToastProvider>
        {screen === "home" && (
          <HomeScreen
            onToggle={handleToggle}
            onOpenDelivery={openDelivery}
            onOpenCash={openCash}
            onSignOut={onSignOut}
          />
        )}
        {screen === "earnings" && <EarningsScreen />}
        {screen === "cash" && <CashScreen />}
        {screen === "profile" && (
          <ProfileScreen onSignOut={onSignOut} />
        )}
        {screen === "delivery" && deliveryId && (
          <DeliveryScreen
            route={{ params: { id: deliveryId } }}
            onBack={backToHome}
          />
        )}
        {offer && (
          <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 100 }}>
            <OfferPlaceholder
              offer={offer}
              onAccept={() => {
                // Accept handled via API call from screen
              }}
              onDecline={() => {}}
              onRefresh={() => {}}
            />
          </View>
        )}
      </ToastProvider>
    </SafeAreaView>
  );
}

function OfferPlaceholder({ offer, onAccept, onDecline, onRefresh }: any) {
  return null;
}
