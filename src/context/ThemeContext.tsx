import { createContext, useContext, useState, useCallback, type ReactNode } from "react";

interface ThemeContextType {
  light: boolean;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType>(null!);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [light, setLight] = useState<boolean>(() => localStorage.getItem("theme") === "light");

  const toggleTheme = useCallback(() => {
    setLight((prev) => {
      const next = !prev;
      localStorage.setItem("theme", next ? "light" : "dark");
      return next;
    });
  }, []);

  return (
    <ThemeContext.Provider value={{ light, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
