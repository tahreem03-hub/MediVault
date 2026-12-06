import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { apiRequest, authRequest, PUBLIC_APP_URL } from "@/src/api";
import { useTheme, makeStyles } from "@/src/theme";
import { storage } from "@/src/utils/storage";
import { uploadForm } from "@/src/utils/upload";

type Screen = "dashboard" | "records" | "share" | "profile" | "settings" | "help" | "emergency" | "add" | "detail" | "search";
type User = { id: string; email: string; name: string };
type RecordItem = { id: string; name: string; document_type: string; record_date: string; upload_date: string; file_size: number; filename?: string };
type Profile = { name: string; email: string; blood_group?: string | null; date_of_birth?: string | null; allergies: string[]; conditions: string[]; emergency_contact: { name?: string; relationship?: string; phone?: string } };
type Emergency = { token: string; patient_id: string; name: string; profile: Profile; selected: Record<string, boolean> };
type ShareItem = { id: string; record_ids: string[]; expires_at: string; active: boolean; token: string; url: string; created_at: string };

const documentTypes = ["Lab report", "Prescription", "X-ray", "Other"];
const bloodGroups = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

function formatDate(value?: string) {
  if (!value) return "Not added";
  const date = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function fileSize(bytes: number) {
  if (!bytes) return "No file attached";
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Icon({ name, size = 22, color }: { name: keyof typeof Ionicons.glyphMap; size?: number; color: string }) {
  return <Ionicons name={name} size={size} color={color} />;
}

function Button({ label, onPress, secondary = false, disabled = false, loading = false, danger = false }: { label: string; onPress: () => void; secondary?: boolean; disabled?: boolean; loading?: boolean; danger?: boolean }) {
  const { colors } = useTheme();
  return (
    <TouchableOpacity accessibilityRole="button" disabled={disabled || loading} onPress={onPress} style={[buttonStyles.button, { backgroundColor: danger ? colors.error : secondary ? colors.brandSecondary : colors.brandPrimary, borderColor: danger ? colors.error : colors.brandPrimary, opacity: disabled ? 0.5 : 1 }]}>
      {loading ? <ActivityIndicator color={secondary ? colors.brandPrimary : colors.onBrandPrimary} /> : <Text style={[buttonStyles.label, { color: secondary ? colors.onBrandSecondary : colors.onBrandPrimary }]}>{label}</Text>}
    </TouchableOpacity>
  );
}

const buttonStyles = StyleSheet.create({ button: { minHeight: 52, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 }, label: { fontSize: 16, fontWeight: "700" } });

export default function Index() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useStyles();

  // --- Public share / emergency routes (no login required) ---
  // On web, check the URL path before any auth logic so the link works in a fresh tab.
  if (typeof window !== "undefined") {
    const path = window.location.pathname;
    const shareMatch = path.match(/^\/share\/([A-Za-z0-9_-]+)$/);
    const emergencyMatch = path.match(/^\/emergency\/([A-Za-z0-9_-]+)$/);
    if (shareMatch) return <PublicSharePage token={shareMatch[1]} />;
    if (emergencyMatch) return <PublicEmergencyPage token={emergencyMatch[1]} />;
  }
  const [phase, setPhase] = useState<"splash" | "onboarding" | "auth" | "app">("splash");
  const [screen, setScreen] = useState<Screen>("dashboard");
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [summary, setSummary] = useState({ records: 0, reports: 0, prescriptions: 0 });
  const [profile, setProfile] = useState<Profile | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<RecordItem | null>(null);
  const [shareRecordId, setShareRecordId] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [booting, setBooting] = useState(true);

  useEffect(() => {
    (async () => {
      const savedToken = await storage.secureGet<string | null>("auth_token", null);
      const savedUser = await storage.getItem<User | null>("medivault_user", null);
      const seen = await storage.getItem<boolean>("onboarding_done", false);
      setToken(savedToken);
      setUser(savedUser);
      setPhase(savedToken ? "app" : seen ? "auth" : "onboarding");
      setBooting(false);
    })();
  }, []);

  useEffect(() => {
    if (phase !== "app" || !token) return;
    refreshHome();
  }, [phase, token]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  async function refreshHome() {
    try {
      const [items, counts, details] = await Promise.all([apiRequest<RecordItem[]>("/records"), apiRequest<typeof summary>("/health-summary"), apiRequest<Profile>("/profile")]);
      setRecords(items); setSummary(counts); setProfile(details); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "We could not load your records."); }
  }

  async function handleAuth(values: { name?: string; email: string; password: string; confirm?: string }) {
    setError("");
    if (!values.email.includes("@")) return setError("Enter a valid email address.");
    if (values.password.length < 8) return setError("Password must be at least 8 characters.");
    if (authMode === "signup" && values.password !== values.confirm) return setError("Passwords do not match.");
    try {
      const result = await authRequest<{ token: string; user: User }>(authMode === "login" ? "/auth/login" : "/auth/signup", values);
      await storage.secureSet("auth_token", result.token); await storage.setItem("medivault_user", result.user);
      setToken(result.token); setUser(result.user); setPhase("app"); setScreen("dashboard");
    } catch (e) { setError(e instanceof Error ? e.message : "We could not sign you in."); }
  }

  function logout() {
    storage.secureRemove("auth_token"); storage.removeItem("medivault_user"); setToken(null); setUser(null); setPhase("auth"); setScreen("dashboard");
  }

  if (booting || phase === "splash") return <Splash onDone={() => setPhase(token ? "app" : "onboarding")} />;
  if (phase === "onboarding") return <Onboarding onDone={async () => { await storage.setItem("onboarding_done", true); setPhase("auth"); }} />;
  if (phase === "auth") return <AuthScreen mode={authMode} setMode={setAuthMode} onSubmit={handleAuth} error={error} />;

  const openRecord = (item: RecordItem) => { setSelectedRecord(item); setScreen("detail"); };
  const open = (next: Screen) => { setError(""); setScreen(next); };
  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      {offline && <View style={styles.offline}><Icon name="cloud-offline-outline" size={18} color={colors.onWarning} /><Text style={styles.offlineText}>No internet. Check your connection and try again.</Text></View>}
      {screen === "dashboard" && <Dashboard user={user} records={records} summary={summary} onOpen={open} onRecord={openRecord} onRefresh={refreshHome} loading={!profile && !error} error={error} />}
      {screen === "records" && <Records records={records} onRecord={openRecord} onAdd={() => open("add")} onSearch={() => open("search")} />}
      {screen === "share" && <ShareScreen records={records} initialRecordId={shareRecordId} toast={setToast} />}
      {screen === "profile" && <ProfileScreen profile={profile} onSave={async (next) => { await apiRequest("/profile", { method: "PUT", body: JSON.stringify(next) }); setProfile(next); setToast("Profile saved."); }} onBack={() => open("dashboard")} onEmergency={() => open("emergency")} />}
      {screen === "settings" && <Settings offline={offline} setOffline={setOffline} onLogout={logout} onHelp={() => open("help")} />}
      {screen === "help" && <Help onBack={() => open("settings")} />}
      {screen === "emergency" && <Emergency profile={profile} user={user} onBack={() => open("dashboard")} />}
      {screen === "add" && <AddRecord onBack={() => open("records")} onSaved={(item) => { setRecords((current) => [item, ...current]); setSummary((current) => ({ ...current, records: current.records + 1 })); setSelectedRecord(item); setScreen("detail"); setToast("Upload Successful"); }} />}
      {screen === "detail" && selectedRecord && <Detail record={selectedRecord} onBack={() => open("records")} onShare={() => { setShareRecordId(selectedRecord.id); open("share"); }} onDelete={async () => { await apiRequest(`/records/${selectedRecord.id}`, { method: "DELETE" }); setRecords((current) => current.filter((item) => item.id !== selectedRecord.id)); setToast("Record deleted."); open("records"); }} />}
      {screen === "search" && <Search records={records} onBack={() => open("records")} onRecord={openRecord} />}
      {toast && <View style={styles.toast}><Icon name="checkmark-circle" size={20} color={colors.onSuccess} /><Text style={styles.toastText}>{toast}</Text></View>}
      {!["add", "detail", "search", "help", "emergency"].includes(screen) && <TabBar active={screen} onChange={open} />}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Public share page — no login required, opened from a share link
// ---------------------------------------------------------------------------
type PublicRecord = { id: string; name: string; document_type: string; record_date: string };
type PublicShareData = { expires_at: string; records: PublicRecord[] };

function PublicSharePage({ token }: { token: string }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [data, setData] = useState<PublicShareData | null>(null);
  const [expired, setExpired] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<PublicShareData>(`/shares/public/${token}`)
      .then(setData)
      .catch(() => setExpired(true))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) return (
    <View style={[styles.root, styles.center]}>
      <ActivityIndicator color={colors.brand} size="large" />
    </View>
  );

  if (expired || !data) return (
    <View style={[styles.root, styles.center, { padding: 32 }]}>
      <Icon name="lock-closed-outline" size={48} color={colors.muted} />
      <Text style={[styles.h2, { textAlign: "center", marginTop: 16 }]}>This link has expired or was removed.</Text>
      <Text style={[styles.body, { textAlign: "center", marginTop: 8 }]}>The owner may have revoked it or it has passed its expiry date.</Text>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={[styles.scrollPad, { paddingTop: 48 }]}>
      <View style={styles.authBrand}>
        <View style={styles.logoMarkSmall}><Icon name="shield-checkmark" size={22} color={colors.onBrandPrimary} /></View>
        <Text style={styles.logoSmall}><Text style={{ color: colors.onSurface }}>Medi</Text><Text style={{ color: colors.brand }}>Vault</Text></Text>
      </View>
      <Text style={styles.h2}>Shared Records</Text>
      <Text style={[styles.muted, { marginBottom: 24 }]}>Shared until {formatDate(data.expires_at)} · Read only</Text>
      {data.records.map((item) => (
        <View key={item.id} style={styles.publicRecordRow}>
          <View style={styles.fileIcon}>
            <Icon name={item.document_type === "X-ray" ? "image-outline" : "document-text-outline"} color={colors.brand} size={22} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle}>{item.name}</Text>
            <Text style={styles.muted}>{item.document_type} · {formatDate(item.record_date)}</Text>
          </View>
        </View>
      ))}
      <Text style={[styles.muted, { textAlign: "center", marginTop: 32 }]}>
        These records were shared via MediVault and are read-only.
      </Text>
    </ScrollView>
  );
}

// ---------------------------------------------------------------------------
// Public emergency page — no login required, opened from an emergency QR code
// ---------------------------------------------------------------------------
type PublicEmergencyData = { active: boolean; message?: string; name?: string; patient_id?: string; blood_group?: string; allergies?: string[]; conditions?: string[]; emergency_contact?: { name?: string; relationship?: string; phone?: string } };

function PublicEmergencyPage({ token }: { token: string }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [data, setData] = useState<PublicEmergencyData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<PublicEmergencyData>(`/emergency/${token}`)
      .then(setData)
      .catch(() => setData({ active: false }))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) return (
    <View style={[styles.root, styles.center]}>
      <ActivityIndicator color={colors.brand} size="large" />
    </View>
  );

  if (!data?.active) return (
    <View style={[styles.root, styles.center, { padding: 32 }]}>
      <Icon name="lock-closed-outline" size={48} color={colors.muted} />
      <Text style={[styles.h2, { textAlign: "center", marginTop: 16 }]}>This emergency ID is no longer active.</Text>
      <Text style={[styles.body, { textAlign: "center", marginTop: 8 }]}>{data?.message || "The owner may have regenerated or deactivated it."}</Text>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={[styles.scrollPad, { paddingTop: 48 }]}>
      <View style={styles.authBrand}>
        <View style={styles.logoMarkSmall}><Icon name="shield-checkmark" size={22} color={colors.onBrandPrimary} /></View>
        <Text style={styles.logoSmall}><Text style={{ color: colors.onSurface }}>Medi</Text><Text style={{ color: colors.brand }}>Vault</Text></Text>
      </View>
      <View style={[styles.warningBox, { marginBottom: 24 }]}>
        <Icon name="warning-outline" color={colors.onWarning} />
        <Text style={styles.warningText}>This is an emergency medical ID. Information may be incomplete. Contact emergency services if needed.</Text>
      </View>
      <Text style={styles.h2}>{data.name}</Text>
      <Text style={[styles.muted, { marginBottom: 24 }]}>Patient ID · {data.patient_id}</Text>
      {data.blood_group && <InfoRow label="Blood group" value={data.blood_group} />}
      {data.allergies?.length ? <InfoRow label="Allergies" value={data.allergies.join(", ")} /> : null}
      {data.conditions?.length ? <InfoRow label="Medical conditions" value={data.conditions.join(", ")} /> : null}
      {data.emergency_contact?.name && (
        <>
          <InfoRow label="Emergency contact" value={data.emergency_contact.name} />
          {data.emergency_contact.relationship && <InfoRow label="Relationship" value={data.emergency_contact.relationship} />}
          {data.emergency_contact.phone && <InfoRow label="Phone" value={data.emergency_contact.phone} />}
        </>
      )}
      <Text style={[styles.muted, { textAlign: "center", marginTop: 32 }]}>Not an official medical ID. For emergencies call 911 or your local emergency number.</Text>
    </ScrollView>
  );
}

function Splash({ onDone }: { onDone: () => void }) {
  const { colors } = useTheme(); const styles = useStyles();
  useEffect(() => { const timer = setTimeout(onDone, 900); return () => clearTimeout(timer); }, [onDone]);
  return <View style={[styles.root, styles.center]}><View style={styles.logoMark}><Icon name="shield-checkmark" size={34} color={colors.onBrandPrimary} /></View><Text style={styles.logo}><Text style={{ color: colors.onSurface }}>Medi</Text><Text style={{ color: colors.brand }}>Vault</Text></Text><Text style={styles.subtitle}>Your health records, safe in one place.</Text><ActivityIndicator style={{ marginTop: 32 }} color={colors.brand} /></View>;
}

function Onboarding({ onDone }: { onDone: () => void }) {
  const { colors } = useTheme(); const styles = useStyles(); const [slide, setSlide] = useState(0);
  const slides = [{ title: "Your Health, All in One Place.", text: "Access your medical records anytime, anywhere with MediVault.", icon: "folder-open-outline" as const }, { title: "Stay Ready for Every Moment.", text: "Keep important health details close when you need them most.", icon: "heart-outline" as const }, { title: "Private by Design.", text: "Your records stay organized and protected in one calm space.", icon: "shield-checkmark-outline" as const }];
  const item = slides[slide];
  return <View style={[styles.root, styles.screenPad]}><TouchableOpacity onPress={onDone} style={styles.skip}><Text style={styles.link}>Skip</Text></TouchableOpacity><View style={styles.onboardBody}><View style={styles.illustration}><Icon name={item.icon} size={72} color={colors.brand} /></View><Text style={styles.h1}>{item.title}</Text><Text style={styles.body}>{item.text}</Text></View><View><View style={styles.dots}>{slides.map((_, index) => <View key={index} style={[styles.dot, { backgroundColor: index === slide ? colors.brand : colors.border }]} />)}</View><Button label={slide === slides.length - 1 ? "Get Started" : "Next"} onPress={() => slide === slides.length - 1 ? onDone() : setSlide(slide + 1)} /></View></View>;
}

function AuthScreen({ mode, setMode, onSubmit, error }: { mode: "login" | "signup"; setMode: (mode: "login" | "signup") => void; onSubmit: (values: { name?: string; email: string; password: string; confirm?: string }) => void; error: string }) {
  const { colors } = useTheme(); const styles = useStyles(); const [name, setName] = useState(""); const [email, setEmail] = useState("demo@medivault.app"); const [password, setPassword] = useState("Demo@1234"); const [confirm, setConfirm] = useState(""); const [show, setShow] = useState(false);
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.root}><ScrollView contentContainerStyle={styles.authPad} keyboardShouldPersistTaps="handled"><View style={styles.authBrand}><View style={styles.logoMarkSmall}><Icon name="shield-checkmark" size={22} color={colors.onBrandPrimary} /></View><Text style={styles.logoSmall}><Text style={{ color: colors.onSurface }}>Medi</Text><Text style={{ color: colors.brand }}>Vault</Text></Text></View><Text style={styles.h1}>{mode === "login" ? "Welcome Back!" : "Create your account"}</Text><Text style={styles.body}>{mode === "login" ? "Sign in to access your health records." : "Start keeping your health details in one safe place."}</Text>{mode === "signup" && <Field label="Full name" value={name} onChangeText={setName} placeholder="Your name" />}{<Field label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" keyboardType="email-address" autoCapitalize="none" />}{<Field label="Password" value={password} onChangeText={setPassword} placeholder="At least 8 characters" secureTextEntry={!show} right={<TouchableOpacity onPress={() => setShow(!show)}><Icon name={show ? "eye-off-outline" : "eye-outline"} color={colors.muted} /></TouchableOpacity>} />}{mode === "signup" && <Field label="Confirm password" value={confirm} onChangeText={setConfirm} placeholder="Repeat password" secureTextEntry />}{mode === "login" && <TouchableOpacity style={styles.forgot}><Text style={styles.link}>Forgot Password?</Text></TouchableOpacity>}{error ? <View style={styles.errorBox}><Icon name="alert-circle-outline" size={18} color={colors.error} /><Text style={styles.errorText}>{error}</Text></View> : null}<Button label={mode === "login" ? "Login" : "Sign Up"} onPress={() => onSubmit({ name, email, password, confirm })} /><View style={styles.or}><View style={styles.line} /><Text style={styles.muted}>OR</Text><View style={styles.line} /></View><Button label="Continue with Google · Coming soon" secondary disabled onPress={() => {}} /><TouchableOpacity style={styles.switchAuth} onPress={() => setMode(mode === "login" ? "signup" : "login")}><Text style={styles.body}>{mode === "login" ? "Don't have an account? " : "Already have an account? "}<Text style={styles.link}>{mode === "login" ? "Sign Up" : "Login"}</Text></Text></TouchableOpacity><Text style={styles.security}><Icon name="lock-closed-outline" size={14} color={colors.muted} /> Your health data is safe and secure.</Text></ScrollView></KeyboardAvoidingView>;
}

function Field({ label, value, onChangeText, placeholder, secureTextEntry = false, right, keyboardType, autoCapitalize = "sentences" }: { label: string; value: string; onChangeText: (value: string) => void; placeholder: string; secureTextEntry?: boolean; right?: React.ReactNode; keyboardType?: "email-address" | "phone-pad"; autoCapitalize?: "none" | "sentences" }) {
  const { colors } = useTheme(); const styles = useStyles();
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><View style={styles.inputWrap}><TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.muted} secureTextEntry={secureTextEntry} keyboardType={keyboardType} autoCapitalize={autoCapitalize} style={styles.input} /><View style={styles.inputRight}>{right}</View></View></View>;
}

function Header({ title, subtitle, onBack, action }: { title: string; subtitle?: string; onBack?: () => void; action?: React.ReactNode }) { const styles = useStyles(); return <View style={styles.header}>{onBack && <TouchableOpacity accessibilityLabel="Back" onPress={onBack} style={styles.iconButton}><Icon name="arrow-back" color={styles.icon.color as string} /></TouchableOpacity>}<View style={{ flex: 1 }}><Text style={styles.h2}>{title}</Text>{subtitle && <Text style={styles.muted}>{subtitle}</Text>}</View>{action}</View>; }

function Dashboard({ user, records, summary, onOpen, onRecord, onRefresh, loading, error }: { user: User | null; records: RecordItem[]; summary: { records: number; reports: number; prescriptions: number }; onOpen: (screen: Screen) => void; onRecord: (record: RecordItem) => void; onRefresh: () => void; loading: boolean; error: string }) {
  const styles = useStyles(); const { colors } = useTheme();
  return <ScrollView contentContainerStyle={styles.scrollPad}><View style={styles.dashboardTop}><View><Text style={styles.muted}>Good morning,</Text><Text style={styles.h1}>{user?.name?.split(" ")[0] || "there"}</Text></View><TouchableOpacity style={styles.bell}><Icon name="notifications-outline" color={colors.brand} /></TouchableOpacity></View>{error ? <View style={styles.errorBox}><Icon name="alert-circle-outline" size={18} color={colors.error} /><Text style={styles.errorText}>{error}</Text><TouchableOpacity onPress={onRefresh}><Text style={styles.link}>Retry</Text></TouchableOpacity></View> : null}<View style={styles.overview}><View style={styles.cardHeader}><Text style={styles.h3}>Health Overview</Text><Icon name="pulse-outline" color={colors.brand} /></View><View style={styles.stats}>{[[summary.records, "Records", "documents-outline"], [summary.reports, "Reports", "flask-outline"], [summary.prescriptions, "Prescriptions", "medkit-outline"]].map(([value, label, icon]) => <View style={styles.stat} key={String(label)}><Icon name={icon as keyof typeof Ionicons.glyphMap} color={colors.brand} size={20} /><Text style={styles.statValue}>{loading ? "—" : value}</Text><Text style={styles.muted}>{label}</Text></View>)}</View></View><Text style={styles.sectionTitle}>Quick Actions</Text><View style={styles.actionGrid}><Action icon="cloud-upload-outline" label="Upload Record" onPress={() => onOpen("add")} /><Action icon="folder-open-outline" label="View Records" onPress={() => onOpen("records")} /><Action icon="share-social-outline" label="Share Records" onPress={() => onOpen("share")} /><Action icon="id-card-outline" label="Emergency ID" onPress={() => onOpen("emergency")} /></View><View style={styles.sectionRow}><Text style={styles.sectionTitle}>Recent Records</Text><TouchableOpacity onPress={() => onOpen("records")}><Text style={styles.link}>See All</Text></TouchableOpacity></View>{records.length ? records.slice(0, 3).map((record) => <RecordRow key={record.id} item={record} onPress={() => onRecord(record)} />) : <View style={styles.empty}><Icon name="folder-open-outline" size={34} color={colors.brand} /><Text style={styles.h3}>No records yet</Text><Text style={styles.bodyCenter}>Tap Upload Record to add your first one.</Text></View>}</ScrollView>;
}

function Action({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) { const styles = useStyles(); const { colors } = useTheme(); return <TouchableOpacity onPress={onPress} style={styles.action}><View style={styles.actionIcon}><Icon name={icon} color={colors.brand} size={23} /></View><Text style={styles.actionLabel}>{label}</Text></TouchableOpacity>; }
function RecordRow({ item, onPress, selectable = false, selected = false, onSelect }: { item: RecordItem; onPress?: () => void; selectable?: boolean; selected?: boolean; onSelect?: () => void }) { const styles = useStyles(); const { colors } = useTheme(); return <TouchableOpacity onPress={onPress} style={styles.recordRow}><View style={styles.fileIcon}><Icon name={item.document_type === "X-ray" ? "image-outline" : "document-text-outline"} color={colors.brand} size={22} /></View><View style={{ flex: 1 }}><Text style={styles.rowTitle} numberOfLines={1}>{item.name}</Text><Text style={styles.muted}>{item.document_type} · {formatDate(item.record_date)}</Text></View>{selectable ? <Pressable onPress={onSelect} style={[styles.checkbox, selected && { backgroundColor: colors.brand }]}>{selected && <Icon name="checkmark" size={15} color={colors.onBrandPrimary} />}</Pressable> : <Icon name="chevron-forward" color={colors.muted} size={20} />}</TouchableOpacity>; }

function Records({ records, onRecord, onAdd, onSearch }: { records: RecordItem[]; onRecord: (item: RecordItem) => void; onAdd: () => void; onSearch: () => void }) { const styles = useStyles(); const { colors } = useTheme(); return <ScrollView contentContainerStyle={styles.scrollPad}><Header title="My Records" subtitle="Your health documents, organized" action={<TouchableOpacity style={styles.addCircle} onPress={onAdd}><Icon name="add" color={colors.onBrandPrimary} /></TouchableOpacity>} /><TouchableOpacity style={styles.searchBar} onPress={onSearch}><Icon name="search" color={colors.muted} /><Text style={styles.muted}>Search your records</Text></TouchableOpacity><Text style={styles.sectionTitle}>{records.length} {records.length === 1 ? "record" : "records"}</Text>{records.length ? records.map((item) => <RecordRow key={item.id} item={item} onPress={() => onRecord(item)} />) : <View style={styles.empty}><Icon name="folder-open-outline" size={34} color={colors.brand} /><Text style={styles.h3}>No records yet</Text><Text style={styles.bodyCenter}>Upload a document to see it here.</Text></View>}</ScrollView>; }

function AddRecord({ onBack, onSaved }: { onBack: () => void; onSaved: (item: RecordItem) => void }) { const styles = useStyles(); const { colors } = useTheme(); const [name, setName] = useState(""); const [type, setType] = useState(""); const [date, setDate] = useState(new Date().toISOString().slice(0, 10)); const [file, setFile] = useState<DocumentPicker.DocumentPickerAsset | null>(null); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  async function choose() { const result = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/jpeg", "image/png"], copyToCacheDirectory: true }); if (!result.canceled) setFile(result.assets[0]); }
  async function save() { setError(""); if (name.trim().length < 2 || name.trim().length > 60) return setError("Document name must be between 2 and 60 characters."); if (!type) return setError("Choose a document type."); if (!date || date > new Date().toISOString().slice(0, 10)) return setError("Record date must be today or earlier."); setSaving(true); try { const response = await uploadForm(`${require("@/src/api").BACKEND_URL}/api/records`, { fields: { name: name.trim(), document_type: type, record_date: date }, files: file ? { file: { uri: file.uri, name: file.name, mimeType: file.mimeType || "application/octet-stream" } } : {}, headers: { Authorization: `Bearer ${await storage.secureGet<string>("auth_token", "")}` } }); const item = await response.json(); if (!response.ok) throw new Error(item.detail || "Your file was not saved."); onSaved(item); } catch (e) { setError(e instanceof Error ? e.message : "Your file was not saved. Check your connection and try again."); } finally { setSaving(false); } }
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.root}><ScrollView contentContainerStyle={styles.scrollPad} keyboardShouldPersistTaps="handled"><Header title="Add New Record" subtitle="Keep your medical documents organized" onBack={onBack} /><TouchableOpacity onPress={choose} style={styles.uploadBox}><Icon name="cloud-upload-outline" size={32} color={colors.brand} /><Text style={styles.h3}>{file ? file.name : "Upload your document"}</Text><Text style={styles.muted}>{file ? fileSize(file.size || 0) : "PDF, JPG or PNG (Max. 10 MB)"}</Text></TouchableOpacity><Text style={styles.sectionTitle}>Document Information</Text><Field label="Document name" value={name} onChangeText={setName} placeholder="e.g. Annual blood work" /><Text style={styles.label}>Document type</Text><View style={styles.chips}>{documentTypes.map((item) => <TouchableOpacity key={item} onPress={() => setType(item)} style={[styles.chip, type === item && { backgroundColor: colors.brand }]}><Text style={[styles.chipText, type === item && { color: colors.onBrandPrimary }]}>{item}</Text></TouchableOpacity>)}</View><Field label="Record date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" keyboardType="email-address" autoCapitalize="none" />{error ? <View style={styles.errorBox}><Icon name="alert-circle-outline" size={18} color={colors.error} /><Text style={styles.errorText}>{error}</Text></View> : null}<Button label="Save Record" loading={saving} disabled={saving} onPress={save} /></ScrollView></KeyboardAvoidingView>; }

function Detail({ record, onBack, onShare, onDelete }: { record: RecordItem; onBack: () => void; onShare: () => void; onDelete: () => Promise<void> }) { const styles = useStyles(); const { colors } = useTheme(); const [confirm, setConfirm] = useState(false); return <ScrollView contentContainerStyle={styles.scrollPad}><Header title="Medical Record" subtitle="View your document details" onBack={onBack} /><View style={styles.preview}><View style={styles.previewIcon}><Icon name="document-text" size={34} color={colors.brand} /></View><Text style={styles.h3}>{record.name}</Text><Text style={styles.muted}>{record.document_type} · {record.filename || "Document"}</Text></View><Text style={styles.sectionTitle}>Record information</Text><InfoRow label="Document type" value={record.document_type} /><InfoRow label="Record date" value={formatDate(record.record_date)} /><InfoRow label="Upload date" value={formatDate(record.upload_date)} /><InfoRow label="File size" value={fileSize(record.file_size)} /><View style={styles.twoButtons}><Button label="Download" secondary onPress={() => {}} /><Button label="Share" onPress={onShare} /></View><TouchableOpacity onPress={() => setConfirm(true)} style={styles.dangerLink}><Icon name="trash-outline" color={colors.error} /><Text style={{ color: colors.error, fontWeight: "700" }}>Delete record</Text></TouchableOpacity><Modal visible={confirm} transparent animationType="fade"><View style={styles.modalShade}><View style={styles.dialog}><Text style={styles.h2}>Delete this record?</Text><Text style={styles.body}>This document will be removed from your records.</Text><View style={styles.twoButtons}><Button label="Cancel" secondary onPress={() => setConfirm(false)} /><Button label="Delete" danger onPress={async () => { setConfirm(false); await onDelete(); }} /></View></View></View></Modal></ScrollView>; }
function InfoRow({ label, value }: { label: string; value: string }) { const styles = useStyles(); return <View style={styles.infoRow}><Text style={styles.muted}>{label}</Text><Text style={styles.rowValue}>{value}</Text></View>; }

function Search({ records, onBack, onRecord }: { records: RecordItem[]; onBack: () => void; onRecord: (item: RecordItem) => void }) { const styles = useStyles(); const { colors } = useTheme(); const [query, setQuery] = useState(""); const [type, setType] = useState(""); const filtered = records.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()) && (!type || item.document_type === type)); return <ScrollView contentContainerStyle={styles.scrollPad}><Header title="Search Records" onBack={onBack} /><View style={styles.searchInput}><Icon name="search" color={colors.muted} /><TextInput autoFocus value={query} onChangeText={setQuery} placeholder="Search by document name" placeholderTextColor={colors.muted} style={styles.input} /></View><View style={styles.chips}>{["", ...documentTypes].map((item) => <TouchableOpacity key={item || "all"} onPress={() => setType(item)} style={[styles.chip, type === item && { backgroundColor: colors.brand }]}><Text style={[styles.chipText, type === item && { color: colors.onBrandPrimary }]}>{item || "All"}</Text></TouchableOpacity>)}</View>{filtered.length ? filtered.map((item) => <RecordRow key={item.id} item={item} onPress={() => onRecord(item)} />) : <View style={styles.empty}><Icon name="search-outline" size={34} color={colors.brand} /><Text style={styles.h3}>No results</Text><Text style={styles.bodyCenter}>Try a different name or filter.</Text></View>}</ScrollView>; }

function ProfileScreen({ profile, onSave, onBack, onEmergency }: { profile: Profile | null; onSave: (profile: Profile) => Promise<void>; onBack: () => void; onEmergency: () => void }) { const styles = useStyles(); const { colors } = useTheme(); const [editing, setEditing] = useState(false); const [draft, setDraft] = useState<Profile>(profile || { name: "", email: "", allergies: [], conditions: [], emergency_contact: {} }); const [tag, setTag] = useState(""); useEffect(() => { if (profile) setDraft(profile); }, [profile]); const update = (key: keyof Profile, value: any) => setDraft((current) => ({ ...current, [key]: value })); async function save() { await onSave(draft); setEditing(false); } return <ScrollView contentContainerStyle={styles.scrollPad}><Header title="My Health Profile" subtitle="Manage your personal health details" onBack={onBack} /><View style={styles.profileCard}><View style={styles.avatar}><Text style={styles.avatarText}>{draft.name?.slice(0, 1) || "M"}</Text></View><View><Text style={styles.h3}>{draft.name || "Your name"}</Text><Text style={styles.muted}>{draft.email}</Text></View></View><View style={styles.sectionRow}><Text style={styles.sectionTitle}>Personal Health Details</Text><TouchableOpacity onPress={() => editing ? save() : setEditing(true)}><Text style={styles.link}>{editing ? "Save" : "Edit Profile"}</Text></TouchableOpacity></View>{editing && <Field label="Full name" value={draft.name} onChangeText={(value) => update("name", value)} placeholder="Your name" />}{!editing ? <><InfoRow label="Blood group" value={draft.blood_group || "Not added"} /><InfoRow label="Date of birth" value={formatDate(draft.date_of_birth || undefined)} /><InfoRow label="Allergies" value={draft.allergies?.join(", ") || "None added"} /><InfoRow label="Medical conditions" value={draft.conditions?.join(", ") || "None added"} /><InfoRow label="Emergency contact" value={draft.emergency_contact?.name || "Not added"} /></> : <><Text style={styles.label}>Blood group</Text><View style={styles.chips}>{bloodGroups.map((item) => <TouchableOpacity key={item} onPress={() => update("blood_group", item)} style={[styles.chip, draft.blood_group === item && { backgroundColor: colors.brand }]}><Text style={[styles.chipText, draft.blood_group === item && { color: colors.onBrandPrimary }]}>{item}</Text></TouchableOpacity>)}</View><Field label="Date of birth" value={draft.date_of_birth || ""} onChangeText={(value) => update("date_of_birth", value)} placeholder="YYYY-MM-DD" autoCapitalize="none" /><Field label="Allergies (add one at a time)" value={tag} onChangeText={setTag} placeholder="e.g. Penicillin" right={<TouchableOpacity onPress={() => { if (tag.trim()) { update("allergies", [...(draft.allergies || []), tag.trim()]); setTag(""); } }}><Icon name="add-circle" color={colors.brand} /></TouchableOpacity>} /><TagList tags={draft.allergies || []} onRemove={(item) => update("allergies", draft.allergies.filter((tagItem) => tagItem !== item))} /><Field label="Medical conditions" value={(draft.conditions || []).join(", ")} onChangeText={(value) => update("conditions", value.split(",").map((item) => item.trim()).filter(Boolean))} placeholder="e.g. Mild asthma" /><Field label="Emergency contact name" value={draft.emergency_contact?.name || ""} onChangeText={(value) => update("emergency_contact", { ...draft.emergency_contact, name: value })} placeholder="Full name" /><Field label="Relationship" value={draft.emergency_contact?.relationship || ""} onChangeText={(value) => update("emergency_contact", { ...draft.emergency_contact, relationship: value })} placeholder="e.g. Brother" /><Field label="Phone" value={draft.emergency_contact?.phone || ""} onChangeText={(value) => update("emergency_contact", { ...draft.emergency_contact, phone: value })} placeholder="03XXXXXXXXX" keyboardType="phone-pad" /></>}<Button label="Emergency Medical ID" secondary onPress={onEmergency} /></ScrollView>; }
function TagList({ tags, onRemove }: { tags: string[]; onRemove: (tag: string) => void }) { const styles = useStyles(); const { colors } = useTheme(); return <View style={styles.tagList}>{tags.map((tag) => <View style={styles.tag} key={tag}><Text style={{ color: colors.brand }}>{tag}</Text><TouchableOpacity onPress={() => onRemove(tag)}><Icon name="close" size={16} color={colors.brand} /></TouchableOpacity></View>)}</View>; }

function Emergency({ profile, user, onBack }: { profile: Profile | null; user: User | null; onBack: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [emergency, setEmergency] = useState<Emergency | null>(null);
  const [settings, setSettings] = useState({ include_blood_group: true, include_allergies: false, include_conditions: false, include_emergency_contact: true });
  const [confirm, setConfirm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [emergencyCopied, setEmergencyCopied] = useState(false);

  useEffect(() => {
    apiRequest<Emergency>("/emergency/generate", { method: "POST", body: JSON.stringify(settings) })
      .then(setEmergency)
      .finally(() => setLoading(false));
  }, []);

  async function regenerate() {
    setConfirm(false);
    setLoading(true);
    try {
      setEmergency(await apiRequest<Emergency>("/emergency/regenerate", { method: "POST", body: JSON.stringify(settings) }));
    } finally {
      setLoading(false);
    }
  }

  async function shareEmergencyId() {
    if (!emergency?.token) return;
    const url = `${PUBLIC_APP_URL}/emergency/${emergency.token}`;
    try {
      await Clipboard.setStringAsync(url);
    } catch {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        try { await navigator.clipboard.writeText(url); } catch { /* silent */ }
      }
    }
    setEmergencyCopied(true);
    setTimeout(() => setEmergencyCopied(false), 2500);
  }

  return (
    <ScrollView contentContainerStyle={styles.scrollPad}>
      <Header title="Emergency Medical ID" subtitle="Help someone support you quickly" onBack={onBack} />
      {(!profile?.blood_group || !profile?.emergency_contact?.name) && (
        <View style={styles.warningBox}>
          <Icon name="warning-outline" color={colors.onWarning} />
          <Text style={styles.warningText}>Add your blood group and emergency contact in your profile for a more useful ID.</Text>
        </View>
      )}
      <View style={styles.emergencyCard}>
        <View style={styles.cardHeader}>
          <View>
            <Text style={styles.h3}>{user?.name}</Text>
            <Text style={styles.muted}>Patient ID · {emergency?.patient_id || "MV-—"}</Text>
          </View>
          <Icon name="shield-checkmark" color={colors.brand} size={28} />
        </View>
        <View style={styles.qr}>
          <View style={styles.qrGrid}>
            {Array.from({ length: 49 }).map((_, i) => (
              <View key={i} style={[styles.qrCell, (i * 7 + i) % 5 < 2 && { backgroundColor: colors.onSurface }]} />
            ))}
          </View>
        </View>
        <Text style={styles.qrText}>Scan for Emergency Details</Text>
        <Text style={styles.mutedCenter}>Not an official medical ID. Information may be incomplete.</Text>
      </View>
      <Text style={styles.sectionTitle}>Emergency information</Text>
      {[["Blood group", "include_blood_group"], ["Allergies", "include_allergies"], ["Medical conditions", "include_conditions"], ["Emergency contact", "include_emergency_contact"]].map(([label, key]) => (
        <View style={styles.switchRow} key={key}>
          <Text style={styles.rowValue}>{label}</Text>
          <Switch value={(settings as any)[key]} onValueChange={(value) => setSettings((current) => ({ ...current, [key]: value }))} trackColor={{ false: colors.border, true: colors.brandSecondary }} thumbColor={(settings as any)[key] ? colors.brand : colors.muted} />
        </View>
      ))}
      <Button
        label={emergencyCopied ? "Link copied!" : "Share Emergency ID"}
        onPress={shareEmergencyId}
        disabled={!emergency?.token || loading}
      />
      <TouchableOpacity onPress={() => setConfirm(true)} style={styles.regenerate}>
        <Icon name="refresh" color={colors.brand} />
        <Text style={styles.link}>Regenerate QR</Text>
      </TouchableOpacity>
      <Modal visible={confirm} transparent animationType="fade">
        <View style={styles.modalShade}>
          <View style={styles.dialog}>
            <Text style={styles.h2}>Regenerate QR code?</Text>
            <Text style={styles.body}>The old QR code will stop working.</Text>
            <View style={styles.twoButtons}>
              <Button label="Cancel" secondary onPress={() => setConfirm(false)} />
              <Button label="Regenerate" onPress={regenerate} />
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

function ShareScreen({ records, initialRecordId, toast }: { records: RecordItem[]; initialRecordId: string | null; toast: (message: string) => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [selected, setSelected] = useState<string[]>(initialRecordId ? [initialRecordId] : []);
  const [expiry, setExpiry] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ShareItem | null>(null);

  useEffect(() => {
    apiRequest<ShareItem[]>("/shares").then(setShares).catch(() => {});
  }, []);

  async function copyToClipboard(url: string) {
    try {
      await Clipboard.setStringAsync(url);
    } catch {
      // expo-clipboard failed — try navigator.clipboard as web fallback
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        try { await navigator.clipboard.writeText(url); } catch { /* silent */ }
      }
    }
    setCopied(true);
    toast("Link copied.");
    setTimeout(() => setCopied(false), 2500);
  }

  async function create() {
    setCreateError("");
    setNewUrl("");
    if (!selected.length) return setCreateError("Choose at least one record to share.");
    const today = new Date().toISOString().slice(0, 10);
    if (!expiry || expiry < today) return setCreateError("Expiry date must be today or a future date (YYYY-MM-DD).");
    setCreating(true);
    try {
      const result = await apiRequest<ShareItem>("/shares", { method: "POST", body: JSON.stringify({ record_ids: selected, expires_at: expiry }) });
      setShares((current) => [result, ...current]);
      setSelected([]);
      setNewUrl(result.url);
      toast("Share link created.");
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "We could not create the link. Check your connection and try again.");
    } finally {
      setCreating(false);
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevokeTarget(null);
    try {
      await apiRequest(`/shares/${target.id}`, { method: "DELETE" });
      setShares((current) => current.filter((item) => item.id !== target.id));
      toast("Share link revoked.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not revoke the link. Try again.");
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.scrollPad}>
      <Header title="Share Records" subtitle="Choose what you want to share" />

      <Text style={styles.sectionTitle}>Your records</Text>
      {records.length === 0 && (
        <View style={styles.empty}>
          <Icon name="folder-open-outline" size={34} color={colors.brand} />
          <Text style={styles.h3}>No records yet</Text>
          <Text style={styles.bodyCenter}>Upload a record first, then share it here.</Text>
        </View>
      )}
      {records.map((item) => (
        <RecordRow
          key={item.id}
          item={item}
          selectable
          selected={selected.includes(item.id)}
          onSelect={() => setSelected((current) => current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id])}
        />
      ))}

      <Field label="Link expiry date" value={expiry} onChangeText={setExpiry} placeholder="YYYY-MM-DD" autoCapitalize="none" />

      {createError ? (
        <View style={styles.errorBox}>
          <Icon name="alert-circle-outline" size={18} color={colors.error} />
          <Text style={styles.errorText}>{createError}</Text>
        </View>
      ) : null}

      <Button label="Create Share Link" onPress={create} loading={creating} disabled={creating} />

      {newUrl ? (
        <View style={styles.linkBox}>
          <Text style={styles.linkUrl} numberOfLines={2} selectable>{newUrl}</Text>
          <TouchableOpacity onPress={() => copyToClipboard(newUrl)} style={styles.copyBtn} accessibilityRole="button" accessibilityLabel="Copy link">
            <Icon name={copied ? "checkmark-circle" : "copy-outline"} color={copied ? colors.success : colors.brand} size={20} />
            <Text style={[styles.link, copied && { color: colors.success }]}>{copied ? "Copied!" : "Copy link"}</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <Text style={styles.sectionTitle}>Active Shares</Text>
      {shares.length === 0 && (
        <View style={styles.empty}>
          <Icon name="share-social-outline" size={34} color={colors.brand} />
          <Text style={styles.bodyCenter}>No active share links yet.</Text>
        </View>
      )}
      {shares.map((share) => (
        <View style={styles.shareRow} key={share.id}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={styles.rowTitle}>{share.record_ids.length} record{share.record_ids.length === 1 ? "" : "s"} shared</Text>
            <Text style={styles.muted}>Expires {formatDate(share.expires_at)}</Text>
            <TouchableOpacity onPress={() => copyToClipboard(share.url)} accessibilityRole="button" style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 }}>
              <Icon name="copy-outline" color={colors.brand} size={15} />
              <Text style={[styles.muted, { color: colors.brand }]} numberOfLines={1}>{share.url}</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity onPress={() => setRevokeTarget(share)} accessibilityRole="button" style={{ paddingLeft: 12, minHeight: 44, justifyContent: "center" }}>
            <Text style={{ color: colors.error, fontWeight: "700" }}>Revoke</Text>
          </TouchableOpacity>
        </View>
      ))}

      {/* Revoke confirm dialog */}
      <Modal visible={!!revokeTarget} transparent animationType="fade">
        <View style={styles.modalShade}>
          <View style={styles.dialog}>
            <Text style={styles.h2}>Revoke this link?</Text>
            <Text style={styles.body}>Anyone with the link will no longer be able to view the shared records.</Text>
            <View style={styles.twoButtons}>
              <Button label="Cancel" secondary onPress={() => setRevokeTarget(null)} />
              <Button label="Revoke" danger onPress={confirmRevoke} />
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

function Settings({ offline, setOffline, onLogout, onHelp }: { offline: boolean; setOffline: (value: boolean) => void; onLogout: () => void; onHelp: () => void }) { const styles = useStyles(); const { colors } = useTheme(); return <ScrollView contentContainerStyle={styles.scrollPad}><Header title="Settings & Privacy" subtitle="Control your MediVault experience" /><View style={styles.settingCard}><View style={styles.switchRow}><View style={{ flex: 1 }}><Text style={styles.rowValue}>Simulate offline</Text><Text style={styles.muted}>Use this to preview the offline upload state.</Text></View><Switch value={offline} onValueChange={setOffline} trackColor={{ false: colors.border, true: colors.brandSecondary }} thumbColor={offline ? colors.brand : colors.muted} /></View></View><SettingRow icon="help-circle-outline" label="Help & About" onPress={onHelp} /><SettingRow icon="shield-checkmark-outline" label="Privacy Policy" onPress={() => {}} /><SettingRow icon="document-text-outline" label="Terms of Use" onPress={() => {}} /><SettingRow icon="settings-outline" label="Data Settings" onPress={() => {}} /><Button label="Log out" secondary onPress={onLogout} /><TouchableOpacity style={styles.deleteLink} onPress={() => {}}><Icon name="trash-outline" color={colors.error} /><Text style={{ color: colors.error, fontWeight: "700" }}>Request Data Deletion</Text></TouchableOpacity></ScrollView>; }
function SettingRow({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) { const styles = useStyles(); const { colors } = useTheme(); return <TouchableOpacity onPress={onPress} style={styles.settingRow}><Icon name={icon} color={colors.brand} /><Text style={styles.rowValue}>{label}</Text><Icon name="chevron-forward" size={20} color={colors.muted} /></TouchableOpacity>; }
function Help({ onBack }: { onBack: () => void }) { const styles = useStyles(); const [open, setOpen] = useState<number | null>(null); const faqs = ["How do I add a medical record?", "Who can see my records?", "What is the Emergency Medical ID?", "How do I revoke a share link?"]; return <ScrollView contentContainerStyle={styles.scrollPad}><Header title="Help & About" subtitle="Simple answers when you need them" onBack={onBack} /><Text style={styles.sectionTitle}>Getting started</Text>{["Add your first record from the Home screen.", "Complete your health profile.", "Create an Emergency Medical ID when ready."].map((item, index) => <View style={styles.step} key={item}><View style={styles.stepNumber}><Text style={styles.stepNumberText}>{index + 1}</Text></View><Text style={styles.body}>{item}</Text></View>)}<Text style={styles.sectionTitle}>Frequently asked questions</Text>{faqs.map((item, index) => <View style={styles.faq} key={item}><TouchableOpacity onPress={() => setOpen(open === index ? null : index)} style={styles.faqTitle}><Text style={styles.rowValue}>{item}</Text><Icon name={open === index ? "chevron-up" : "chevron-down"} color={useTheme().colors.brand} /></TouchableOpacity>{open === index && <Text style={styles.body}>{["Tap Upload Record, choose a file, and add its details before saving.", "Only you can access your private records unless you create a share link.", "It lets a stranger see only the emergency details you choose.", "Open Share Records and tap Revoke beside the active link."][index]}</Text>}</View>)}<Button label="Contact support" secondary onPress={() => {}} /><Text style={styles.footerNote}>Not an official medical ID or medical advice. Emergency info may be incomplete. Version 1.0</Text></ScrollView>; }

function TabBar({ active, onChange }: { active: Screen; onChange: (screen: Screen) => void }) { const styles = useStyles(); const { colors } = useTheme(); const tabs: [Screen, string, keyof typeof Ionicons.glyphMap][] = [["dashboard", "Home", "home-outline"], ["records", "Records", "folder-open-outline"], ["share", "Share", "share-social-outline"], ["profile", "Profile", "person-outline"]]; return <View style={styles.tabBar}>{tabs.map(([screen, label, icon]) => <TouchableOpacity key={screen} onPress={() => onChange(screen)} style={styles.tab}><Icon name={icon} color={active === screen ? colors.brand : colors.muted} size={22} /><Text style={[styles.tabText, active === screen && { color: colors.brand }]}>{label}</Text></TouchableOpacity>)}<TouchableOpacity onPress={() => onChange("settings")} style={styles.tab}><Icon name="menu-outline" color={colors.muted} size={22} /><Text style={styles.tabText}>More</Text></TouchableOpacity></View>; }

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface }, center: { alignItems: "center", justifyContent: "center" }, screenPad: { paddingHorizontal: 24, paddingBottom: 24 }, scrollPad: { padding: 24, paddingBottom: 110 }, authPad: { padding: 24, paddingTop: 52, paddingBottom: 40 }, logoMark: { width: 72, height: 72, borderRadius: 24, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" }, logoMarkSmall: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" }, logo: { fontSize: 32, fontWeight: "800", marginTop: 16 }, logoSmall: { fontSize: 24, fontWeight: "800", marginLeft: 12 }, subtitle: { color: colors.muted, fontSize: 16, marginTop: 8 }, authBrand: { flexDirection: "row", alignItems: "center", marginBottom: 42 }, h1: { color: colors.onSurface, fontSize: 32, lineHeight: 38, fontWeight: "800", marginBottom: 8 }, h2: { color: colors.onSurface, fontSize: 24, lineHeight: 30, fontWeight: "700" }, h3: { color: colors.onSurface, fontSize: 20, lineHeight: 26, fontWeight: "700" }, body: { color: colors.onSurfaceSecondary, fontSize: 16, lineHeight: 24 }, bodyCenter: { color: colors.muted, fontSize: 16, lineHeight: 24, textAlign: "center" }, muted: { color: colors.muted, fontSize: 14, lineHeight: 20 }, link: { color: colors.brand, fontSize: 16, fontWeight: "700" }, skip: { alignSelf: "flex-end", minHeight: 48, justifyContent: "center" }, onboardBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingBottom: 40 }, illustration: { width: 168, height: 168, borderRadius: 84, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center", marginBottom: 40 }, dots: { flexDirection: "row", justifyContent: "center", gap: 8, marginBottom: 24 }, dot: { width: 8, height: 8, borderRadius: 8 }, field: { marginBottom: 18 }, label: { color: colors.onSurface, fontSize: 14, fontWeight: "700", marginBottom: 8 }, inputWrap: { minHeight: 52, borderWidth: 1, borderColor: colors.border, borderRadius: 12, flexDirection: "row", alignItems: "center", backgroundColor: colors.surfaceSecondary, paddingHorizontal: 14 }, input: { flex: 1, color: colors.onSurface, fontSize: 16, minHeight: 50 }, inputRight: { marginLeft: 8 }, forgot: { alignSelf: "flex-end", minHeight: 42, justifyContent: "center", marginTop: -10, marginBottom: 12 }, or: { flexDirection: "row", alignItems: "center", gap: 12, marginVertical: 24 }, line: { height: 1, backgroundColor: colors.divider, flex: 1 }, security: { color: colors.muted, textAlign: "center", marginTop: 32, fontSize: 14 }, switchAuth: { alignItems: "center", marginTop: 24 }, header: { flexDirection: "row", alignItems: "center", marginBottom: 28, gap: 12 }, iconButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: colors.surfaceTertiary }, icon: { color: colors.onSurface }, dashboardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 28 }, bell: { width: 48, height: 48, borderRadius: 16, backgroundColor: colors.brandSecondary, alignItems: "center", justifyContent: "center" }, overview: { backgroundColor: colors.brandPrimary, borderRadius: 20, padding: 20, marginBottom: 28 }, cardHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, stats: { flexDirection: "row", justifyContent: "space-between", marginTop: 24 }, stat: { flex: 1, alignItems: "center", gap: 5 }, statValue: { color: colors.onBrandPrimary, fontSize: 26, fontWeight: "800" }, sectionTitle: { color: colors.onSurface, fontSize: 20, fontWeight: "700", marginBottom: 16, marginTop: 8 }, actionGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginBottom: 24 }, action: { width: "48%", minHeight: 104, backgroundColor: colors.surfaceSecondary, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, justifyContent: "space-between" }, actionIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" }, actionLabel: { color: colors.onSurface, fontWeight: "700", fontSize: 14 }, sectionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, recordRow: { minHeight: 72, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider }, fileIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: colors.surfaceTertiary, alignItems: "center", justifyContent: "center" }, rowTitle: { color: colors.onSurface, fontSize: 16, fontWeight: "700", marginBottom: 3 }, empty: { alignItems: "center", padding: 32, backgroundColor: colors.surfaceTertiary, borderRadius: 18, marginTop: 8 }, addCircle: { width: 48, height: 48, borderRadius: 16, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" }, searchBar: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, marginBottom: 24 }, searchInput: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, marginBottom: 16 }, uploadBox: { minHeight: 168, borderRadius: 18, borderWidth: 1.5, borderColor: colors.brand, borderStyle: "dashed", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: colors.surfaceTertiary, marginBottom: 28, padding: 20 }, chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 20 }, chip: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: colors.border, justifyContent: "center", backgroundColor: colors.surfaceSecondary }, chipText: { color: colors.onSurfaceSecondary, fontSize: 14, fontWeight: "600" }, preview: { alignItems: "center", backgroundColor: colors.surfaceTertiary, borderRadius: 20, padding: 24, marginBottom: 28 }, previewIcon: { width: 68, height: 68, borderRadius: 20, backgroundColor: colors.brandSecondary, alignItems: "center", justifyContent: "center", marginBottom: 14 }, infoRow: { paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: colors.divider, gap: 5 }, rowValue: { color: colors.onSurface, fontSize: 16, fontWeight: "600" }, twoButtons: { flexDirection: "row", gap: 12, marginTop: 24 }, twoButtons: { flexDirection: "row", gap: 12, marginTop: 24 }, dangerLink: { minHeight: 52, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8, marginTop: 16 }, checkbox: { width: 26, height: 26, borderRadius: 8, borderWidth: 1.5, borderColor: colors.brand, alignItems: "center", justifyContent: "center" }, profileCard: { flexDirection: "row", alignItems: "center", gap: 16, padding: 20, borderRadius: 20, backgroundColor: colors.surfaceTertiary, marginBottom: 28 }, avatar: { width: 62, height: 62, borderRadius: 31, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" }, avatarText: { color: colors.onBrandPrimary, fontSize: 26, fontWeight: "800" }, tagList: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }, tag: { flexDirection: "row", gap: 6, alignItems: "center", paddingHorizontal: 10, minHeight: 32, borderRadius: 999, backgroundColor: colors.brandSecondary }, emergencyCard: { backgroundColor: colors.surfaceSecondary, borderRadius: 20, borderWidth: 1, borderColor: colors.border, padding: 20, alignItems: "center", marginBottom: 24 }, qr: { width: 164, height: 164, alignItems: "center", justifyContent: "center", backgroundColor: colors.onBrandPrimary, marginVertical: 22 }, qrGrid: { width: 140, height: 140, flexDirection: "row", flexWrap: "wrap" }, qrCell: { width: 20, height: 20, backgroundColor: colors.onBrandPrimary }, qrText: { color: colors.onSurface, fontSize: 16, fontWeight: "700", marginBottom: 8 }, mutedCenter: { color: colors.muted, textAlign: "center", fontSize: 12, lineHeight: 18 }, switchRow: { minHeight: 60, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: colors.divider }, warningBox: { flexDirection: "row", gap: 10, alignItems: "flex-start", padding: 14, borderRadius: 14, backgroundColor: colors.warning, marginBottom: 20 }, warningText: { color: colors.onWarning, fontSize: 14, lineHeight: 20, flex: 1 }, regenerate: { minHeight: 52, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8 }, settingCard: { backgroundColor: colors.surfaceTertiary, borderRadius: 16, paddingHorizontal: 16, marginBottom: 16 }, settingRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: 1, borderBottomColor: colors.divider }, deleteLink: { minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 16 }, step: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: 18 }, stepNumber: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" }, stepNumberText: { color: colors.onBrandPrimary, fontWeight: "800" }, faq: { paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: colors.divider }, faqTitle: { minHeight: 32, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }, footerNote: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 24 }, errorBox: { flexDirection: "row", gap: 8, alignItems: "center", padding: 14, borderRadius: 12, backgroundColor: `${colors.error}12`, marginBottom: 16 }, errorText: { color: colors.error, flex: 1, fontSize: 14, lineHeight: 20 }, offline: { minHeight: 38, backgroundColor: colors.warning, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 12 }, offlineText: { color: colors.onWarning, fontSize: 12, fontWeight: "600" }, toast: { position: "absolute", left: 20, right: 20, bottom: 82, minHeight: 52, borderRadius: 14, backgroundColor: colors.success, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 16, zIndex: 20 }, toastText: { color: colors.onSuccess, fontSize: 15, fontWeight: "700" }, modalShade: { flex: 1, backgroundColor: "rgba(31,41,55,0.45)", alignItems: "center", justifyContent: "center", padding: 24 }, dialog: { width: "100%", borderRadius: 20, backgroundColor: colors.surfaceSecondary, padding: 24 }, shareRow: { minHeight: 72, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.divider }, tabBar: { minHeight: 72, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surfaceSecondary, flexDirection: "row", justifyContent: "space-around", alignItems: "center" }, tab: { minWidth: 56, minHeight: 56, alignItems: "center", justifyContent: "center", gap: 3 }, tabText: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  linkBox: { borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceTertiary, padding: 14, marginTop: 16, marginBottom: 8, gap: 10 },
  linkUrl: { color: colors.onSurface, fontSize: 13, lineHeight: 18 },
  copyBtn: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", minHeight: 36 },
  publicRecordRow: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider },
}));