// @ts-nocheck
import React, { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { apiRequest, storeSessionToken } from "../api-adapter";
import {
  Button,
  Card,
  Field,
  Spinner,
  StatusPill,
  ToastProvider,
  useToast,
  cx,
} from "../ui-redesign";
import { c, r, t, MIN_TOUCH } from "../theme-redesign";

const DEMO_ACCOUNTS = [
  { name: "Arjun Mehta", phone: "9876543210", pin: "1234", zone: "Indiranagar" },
  { name: "Priya Nair", phone: "9876543211", pin: "4321", zone: "Koramangala" },
];

export function SignInScreen() {
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const toast = useToast();

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setRestoring(false);
    }, 1500);

    (async () => {
      try {
        const state = await apiRequest("/api/rider/state");
        if (!cancelled) {
          // Session exists; navigate handled by App.tsx
          // We signal via a global callback set by App
          if ((globalThis as any).__onSessionRestored) (globalThis as any).__onSessionRestored(state);
        }
      } catch {
        if (!cancelled) setRestoring(false);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  const signIn = async (nextPhone = phone, nextPin = pin) => {
    if (loading) return;
    setError(null);
    const digits = nextPhone.replace(/\D/g, "");
    if (digits.length !== 10) {
      setError("Enter your 10-digit mobile number.");
      return;
    }
    if (!/^\d{4}$/.test(nextPin)) {
      setError("Your Savour PIN is 4 digits.");
      return;
    }
    setLoading(true);
    try {
      const result = await apiRequest("/api/auth/signin", {
        method: "POST",
        body: JSON.stringify({ phone: nextPhone, pin: nextPin }),
      });
      if (result.token) storeSessionToken(result.token);
      if ((globalThis as any).__onSignIn) (globalThis as any).__onSignIn();
    } catch (requestError: any) {
      setError(requestError?.message ?? "Sign in failed. Try again.");
    } finally {
      setLoading(false);
    }
  };

  if (restoring) {
    return (
      <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
        <View style={styles.brandRow}>
          <View style={styles.mark} />
          <View>
            <Text style={styles.brandName}>Savour</Text>
            <Text style={styles.brandSub}>Rider</Text>
          </View>
        </View>
        <View style={styles.spinnerRow}>
          <ActivityIndicator size="large" color={c.brand} />
          <Text style={styles.restoringText}>Checking for an existing session…</Text>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      <View style={styles.brandRow}>
        <View style={styles.mark} />
        <View>
          <Text style={styles.brandName}>Savour</Text>
          <Text style={styles.brandSub}>Rider</Text>
        </View>
      </View>

      <View style={styles.headingContainer}>
        <Text style={styles.heading}>Deliver with Savour.</Text>
        <Text style={styles.subheading}>
          Sign in to go online, accept deliveries, navigate with live routes and track every rupee you earn.
        </Text>
      </View>

      {error && (
        <View style={[styles.errorBanner, { backgroundColor: c.dangerSoft }]}>
          <Text style={[styles.errorText, { color: c.danger }]}>{error}</Text>
        </View>
      )}

      <Card style={styles.card}>
        <Field
          label="Mobile number"
          value={phone}
          onChangeText={(v) => setPhone(v.replace(/\D/g, "").slice(0, 10))}
          placeholder="98765 43210"
          keyboardType="numeric"
          maxLength={10}
          error={error && error.toLowerCase().includes("mobile") ? error : null}
        />
        <Field
          label="Savour PIN"
          value={pin}
          onChangeText={(v) => setPin(v.replace(/\D/g, "").slice(0, 4))}
          placeholder="4-digit PIN"
          secureTextEntry
          keyboardType="numeric"
          maxLength={4}
          hint="Your PIN is set by Savour rider onboarding."
          error={error && !error.toLowerCase().includes("mobile") ? error : null}
        />
        <Button
          variant="primary"
          size="lg"
          fullWidth
          loading={loading}
          onPress={signIn}
          disabled={loading}
        >
          {loading ? "Signing in…" : "Sign in"}
        </Button>
      </Card>

      {error && !loading && (
        <View style={styles.hintRow}>
          <Text style={styles.hintText}>
            Still stuck? Try a demo partner below — if that works, your number or PIN was mistyped.
          </Text>
        </View>
      )}

      <View style={styles.demoCard}>
        <View style={styles.demoHeader}>
          <Text style={styles.demoTitle}>Demo partner access</Text>
        </View>
        {DEMO_ACCOUNTS.map((account) => (
          <TouchableOpacity
            key={account.phone}
            onPress={() => {
              setPhone(account.phone);
              setPin(account.pin);
              setError(null);
              signIn(account.phone, account.pin);
            }}
            disabled={loading}
            style={[styles.demoRow, loading && { opacity: 0.6 }]}
          >
            <View style={styles.demoAvatar}>
              <Text style={styles.demoAvatarText}>🛵</Text>
            </View>
            <View style={styles.demoInfo}>
              <Text style={styles.demoName}>{account.name}</Text>
              <Text style={styles.demoSub}>{account.phone} · PIN {account.pin} · {account.zone}</Text>
            </View>
          </TouchableOpacity>
        ))}
        <Text style={styles.demoNote}>
          Demo partners are seeded in this environment. Tap one to sign in instantly.
        </Text>
      </View>

      <View style={styles.footer}>
        <Text style={styles.footerText}>
          By continuing you agree to Savour&apos;s partner terms and privacy policy. Never use the app while riding.
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = {
  screen: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: 20, paddingBottom: 30 },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: Platform.OS === "ios" ? 50 : 20,
    marginBottom: 20,
  },
  mark: { width: 44, height: 44, borderRadius: 12, backgroundColor: c.brand },
  brandName: { fontSize: 20, fontWeight: "800", color: c.ink, letterSpacing: -0.5 },
  brandSub: { fontSize: 11, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 1 },
  spinnerRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 20 },
  restoringText: { fontSize: 14, color: c.inkSoft },
  headingContainer: { marginBottom: 24 },
  heading: { fontSize: 26, fontWeight: "800", color: c.ink, lineHeight: 32 },
  subheading: { fontSize: 15, color: c.inkSoft, marginTop: 6, lineHeight: 22 },
  errorBanner: {
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  errorText: { fontSize: 13, lineHeight: 18 },
  card: { marginTop: 16, marginBottom: 16 },
  hintRow: { marginTop: 8 },
  hintText: { fontSize: 12, color: c.inkMuted, textAlign: "center" },
  demoCard: {
    marginTop: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.surfaceMuted,
    overflow: "hidden",
  },
  demoHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 14,
  },
  demoTitle: { fontSize: 13, fontWeight: "700", color: c.inkSoft, textTransform: "uppercase", letterSpacing: 0.1 },
  demoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  demoAvatar: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: c.brandTint,
    alignItems: "center",
    justifyContent: "center",
  },
  demoAvatarText: { fontSize: 18 },
  demoInfo: { flex: 1 },
  demoName: { fontSize: 14, fontWeight: "700", color: c.ink },
  demoSub: { fontSize: 12, color: c.inkMuted },
  demoNote: { fontSize: 12, color: c.inkMuted, paddingHorizontal: 16, paddingBottom: 14, lineHeight: 18 },
  footer: { marginTop: 24, alignItems: "center" },
  footerText: { fontSize: 11, color: c.inkMuted, lineHeight: 18, textAlign: "center" },
};
