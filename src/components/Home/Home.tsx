import { useState, useRef, useEffect } from "react";
import styles from "./Home.module.css";
import VuMeter from "../VuMeter/VuMeter";
import { useAuth } from "../../context/AuthContext";

const MIN_DEG = 55;
const IDLE_MAX = 70;

export default function Home() {
  const [needleDeg, setNeedleDeg] = useState(MIN_DEG);
  const [menuOpen, setMenuOpen] = useState(false);
  const { logout } = useAuth();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleClick);
    return () => document.removeEventListener("pointerdown", handleClick);
  }, [menuOpen]);

  return (
    <div className={styles.home}>
      <div className={styles.header}>
        <div className={styles.logo}>
          <h1 className={styles.logo_text}>VU</h1>
          <VuMeter needleDeg={needleDeg} className={styles.vu_meter} />
        </div>
        <button className={styles.logout_btn} onClick={logout}>LOGOUT</button>
        <div className={styles.menu_wrapper} ref={menuRef}>
          <button className={styles.menu_btn} onClick={() => setMenuOpen(!menuOpen)}>
            <span /><span /><span />
          </button>
          {menuOpen && (
            <div className={styles.dropdown}>
              <button onClick={logout}>LOGOUT</button>
            </div>
          )}
        </div>
      </div>
      <section className={styles.main}>
        <div className={styles.projects}></div>
      </section>
    </div>
  );
}
