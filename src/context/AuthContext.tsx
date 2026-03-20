import { createContext, useContext, useState, useCallback, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

const API = import.meta.env.VITE_API_URL || "http://localhost:4000";

interface AuthResult {
  ok: boolean;
  error?: string;
  status?: number;
}

interface AuthContextType {
  token: string | null;
  login: (email: string, password: string) => Promise<AuthResult>;
  signup: (email: string, password: string, inviteCode: string, displayName?: string) => Promise<AuthResult>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("token"));
  const navigate = useNavigate();

  const login = useCallback(async (email: string, password: string): Promise<AuthResult> => {
    try {
      const res = await fetch(`${API}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!res.ok) {
        const data = await res.json();
        return { ok: false, error: data.error || "Login failed", status: res.status };
      }
      const { token } = await res.json();
      localStorage.setItem("token", token);
      setToken(token);
      navigate("/");
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error" };
    }
  }, [navigate]);

  const signup = useCallback(async (email: string, password: string, inviteCode: string, displayName?: string): Promise<AuthResult> => {
    try {
      const res = await fetch(`${API}/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, inviteCode, displayName: displayName || undefined }),
      });
      if (!res.ok) {
        const data = await res.json();
        return { ok: false, error: data.error || "Signup failed", status: res.status };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error" };
    }
  }, [navigate]);

  const logout = useCallback(() => {
    localStorage.removeItem("token");
    setToken(null);
    navigate("/login");
  }, [navigate]);

  return (
    <AuthContext.Provider value={{ token, login, signup, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
