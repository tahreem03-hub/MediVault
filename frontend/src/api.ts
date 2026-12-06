import Constants from "expo-constants";
import { storage } from "@/src/utils/storage";

const configuredUrl = Constants.expoConfig?.extra?.backendUrl || process.env.EXPO_PUBLIC_BACKEND_URL || "";
export const BACKEND_URL = configuredUrl.replace(/\/$/, "");

// Public-facing app URL used to build share links and QR codes.
// Never falls back to localhost — if unset it uses the backend host on port 8081 for local dev.
const configuredAppUrl = Constants.expoConfig?.extra?.publicAppUrl || process.env.EXPO_PUBLIC_APP_URL || "";
export const PUBLIC_APP_URL = configuredAppUrl.replace(/\/$/, "") || BACKEND_URL.replace(/:8001$/, ":8081").replace(/:8000$/, ":8081");

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await storage.secureGet<string | null>("auth_token", null);
  const response = await fetch(`${BACKEND_URL}/api${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
  return data as T;
}

export async function authRequest<T>(path: string, body: unknown): Promise<T> {
  return apiRequest<T>(path, { method: "POST", body: JSON.stringify(body) });
}
