import { useState, useRef, useCallback, useEffect } from "react";
import styles from "./Login.module.css";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";

import Knob from "../Knob/Knob";
import VuMeter from "../VuMeter/VuMeter";

const DISPLAY_WIDTH = 8;
const SCROLL_SPEED = 200;
const FLASH_DURATION = 300;
const FLASH_COUNT = 3;
const MARQUEE_TEXT = "VU closed test 0.1a - please email ani@weirdinsi.de or contact me with any glitches or bugs * ";

function useSegDisplay() {
  const [text, setText] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout>>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval>>(null);
  const [clock, setClock] = useState(() => {
    const now = new Date();
    return now.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });

  useEffect(() => {
    const id = setInterval(() => {
      const now = new Date();
      setClock(now.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const showError = useCallback((code: number, message: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (intervalRef.current) clearInterval(intervalRef.current);

    const codeStr = String(code);
    let flashCount = 0;

    const flash = () => {
      if (flashCount >= FLASH_COUNT * 2) {
        startScroll(message.toUpperCase());
        return;
      }
      setText(flashCount % 2 === 0 ? codeStr.padStart(DISPLAY_WIDTH) : "");
      flashCount++;
      timerRef.current = setTimeout(flash, FLASH_DURATION);
    };

    const startScroll = (msg: string) => {
      const padded = " ".repeat(DISPLAY_WIDTH) + msg + " ".repeat(DISPLAY_WIDTH);
      let pos = 0;
      intervalRef.current = setInterval(() => {
        setText(padded.slice(pos, pos + DISPLAY_WIDTH));
        pos++;
        if (pos > padded.length - DISPLAY_WIDTH) {
          clearInterval(intervalRef.current!);
          setText("");
        }
      }, SCROLL_SPEED);
    };

    flash();
  }, []);

  const clear = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (intervalRef.current) clearInterval(intervalRef.current);
    setText("");
  }, []);

  const display = text || clock;
  const isError = text !== "";

  return { display, isError, showError, clear };
}

export default function Login() {
  const { login, signup } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showRegister, setShowRegister] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState("");

  const MIN_DEG = 55;
  const MAX_DEG = 120;
  const PASSWORD_MAX_DEG = 105;
  const PEAK_MIN = 110;
  const PEAK_MAX = 120;
  const PEAK_THRESHOLD = 90;
  const DEG_PER_CHAR = 15;

  const [needleDeg, setNeedleDeg] = useState(MIN_DEG);
  const decayRef = useRef<ReturnType<typeof setInterval>>(null);
  const peakTimeoutRef = useRef<ReturnType<typeof setTimeout>>(null);
  const degRef = useRef(MIN_DEG);
  const preSubmitDeg = useRef(MIN_DEG);
  const peakingRef = useRef(false);
  
  const lockedRef = useRef(false);
  const failedRef = useRef(false);
  const { light, toggleTheme } = useTheme();
  const { display, isError, showError, clear } = useSegDisplay();

  const getFloor = useCallback(() => {
    return MIN_DEG + (PASSWORD_MAX_DEG - MIN_DEG) * Math.min(password.length / 7, 1);
  }, [password]);

  const settleToFloor = useCallback((floor: number) => {
    if (decayRef.current) clearInterval(decayRef.current);
    if (degRef.current <= floor) return;
    decayRef.current = setInterval(() => {
      const next = degRef.current - 1.5;
      if (next <= floor) {
        degRef.current = floor;
        setNeedleDeg(floor);
        clearInterval(decayRef.current!);
      } else {
        degRef.current = next;
        setNeedleDeg(next);
      }
    }, 40);
  }, []);

  const bump = useCallback((floor = MIN_DEG, cap = MAX_DEG) => {
    const jitter = (Math.random() - 0.5) * 3;
    const clamped = Math.min(degRef.current, cap);
    const next = Math.min(clamped + DEG_PER_CHAR + jitter, cap);
    degRef.current = next;
    setNeedleDeg(next);

    if (decayRef.current) clearInterval(decayRef.current);
    decayRef.current = setInterval(() => {
      const settle = degRef.current - 1.5;
      if (settle <= floor) {
        degRef.current = floor;
        setNeedleDeg(floor);
        clearInterval(decayRef.current!);
      } else {
        degRef.current = settle;
        setNeedleDeg(settle);
      }
    }, 40);
  }, []);

  const startPeaking = useCallback(() => {
    if (peakingRef.current) return;
    peakingRef.current = true;
    if (decayRef.current) clearInterval(decayRef.current);
    if (peakTimeoutRef.current) clearTimeout(peakTimeoutRef.current);
    decayRef.current = setInterval(() => {
      const jitter = PEAK_MIN + Math.random() * (PEAK_MAX - PEAK_MIN);
      degRef.current = jitter;
      setNeedleDeg(jitter);
    }, 60);
  }, []);

  const stopPeaking = useCallback((floor: number) => {
    if (peakTimeoutRef.current) clearTimeout(peakTimeoutRef.current);
    peakTimeoutRef.current = setTimeout(() => {
      peakingRef.current = false;
      lockedRef.current = true;
      if (decayRef.current) clearInterval(decayRef.current);
      decayRef.current = setInterval(() => {
        const settle = degRef.current - 1.5;
        if (settle <= floor) {
          degRef.current = floor;
          setNeedleDeg(floor);
          clearInterval(decayRef.current!);
        } else {
          degRef.current = settle;
          setNeedleDeg(settle);
        }
      }, 40);
    }, 1500);
  }, []);

  const unlock = useCallback(() => {
    if (!lockedRef.current) return;
    lockedRef.current = false;
  }, []);

  const handleSubmit = useCallback(async () => {
    clear();

    if (!email && !password) {
      showError(400, "ENTER EMAIL AND PASSWORD");
      return;
    }
    if (!email) {
      showError(400, "ENTER EMAIL");
      return;
    }
    if (!password) {
      showError(400, "ENTER PASSWORD");
      return;
    }

    if (showRegister) {
      if (password !== confirmPassword) {
        showError(400, "PASSWORDS DO NOT MATCH");
        return;
      }
      if (password.length < 8) {
        showError(400, "PASSWORD MIN 8 CHARS");
        return;
      }
      if (!inviteCode) {
        showError(400, "ENTER INVITE CODE");
        return;
      }
      preSubmitDeg.current = degRef.current;
      startPeaking();
      const result = await signup(email, password, inviteCode, displayName || undefined);
      if (result.ok) {
        stopPeaking(preSubmitDeg.current);
        showError(200, "CHECK YOUR EMAIL TO VERIFY YOUR ACCOUNT");
      } else {
        showError(result.status || 500, result.error?.toUpperCase() || "SIGNUP FAILED");
        failedRef.current = true;
        stopPeaking(preSubmitDeg.current);
      }
    } else {
      preSubmitDeg.current = degRef.current;
      startPeaking();
      const result = await login(email, password);
      if (!result.ok) {
        showError(result.status || 500, result.error?.toUpperCase() || "LOGIN FAILED");
        failedRef.current = true;
        stopPeaking(preSubmitDeg.current);
      }
    }
  }, [email, password, confirmPassword, displayName, showRegister, startPeaking, stopPeaking, login, signup, showError, clear]);

  return (
    <div className={`${styles.page} ${light ? styles.light : ""}`}>
      <div className={styles.page_content}>
        <div className={styles.top_row}>
          <div className={styles.seg_display_wrap}>
            <div className={styles.switch_block}>
              <span className={styles.switch_label}>mode</span>
              <div className={styles.switch_track} onClick={() => toggleTheme()}>
                <div className={styles.switch_cutout}>
                  <div className={`${styles.switch_paddle} ${light ? styles.switch_on : ""}`} />
                </div>
              </div>
            </div>
            <div className={`${styles.seg_display} ${isError ? styles.seg_error : ""}`}>
              <span className={styles.seg_ghost}>{"8".repeat(DISPLAY_WIDTH)}</span>
              <span className={styles.seg_text}>{display}</span>
            </div>
          </div>
          <div className={styles.knob_row}>
            <Knob defaultValue={10} />
            <Knob defaultValue={3} />
          </div>
        </div>
        <VuMeter
          needleDeg={needleDeg}
          peakThreshold={PEAK_THRESHOLD}
          light={light}
          className={styles.vu_meter}
          onPointerDown={() => bump(getFloor())}
        />
        <form
          className={styles.login_inputs}
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <div className={styles.input_wrap}>
            <input
              type="email"
              placeholder="email"
              className={styles.input}
              value={email}
              onChange={(e) => {
                if (failedRef.current) {
                  failedRef.current = false;
                  setPassword("");
                  clear();
                }
                const grew = e.target.value.length > email.length;
                setEmail(e.target.value);
                unlock();
                if (grew) bump(MIN_DEG);
                else settleToFloor(MIN_DEG);
              }}
            />
          </div>
          <div className={styles.input_wrap}>
            <input
              type="password"
              placeholder="password"
              className={styles.input}
              value={password}
              onChange={(e) => {
                let val = e.target.value;
                const wasReset = failedRef.current;
                if (failedRef.current) {
                  failedRef.current = false;
                  val = val.slice(-1);
                  clear();
                }
                const grew = wasReset || val.length > password.length;
                setPassword(val);
                unlock();
                const len = val.length;
                const floor =
                  MIN_DEG + (PASSWORD_MAX_DEG - MIN_DEG) * Math.min(len / 7, 1);
                if (grew) {
                  bump(floor, PASSWORD_MAX_DEG);
                } else {
                  settleToFloor(floor);
                }
              }}
            />
          </div>
          {showRegister && (
            <div className={styles.register_fields}>
              <div className={styles.input_wrap}>
                <input
                  type="password"
                  placeholder="confirm password"
                  className={styles.input}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </div>
              <div className={styles.input_wrap}>
                <input
                  type="text"
                  placeholder="display name"
                  className={styles.input}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
              <div className={styles.input_wrap}>
                <input
                  type="text"
                  placeholder="invite code"
                  className={styles.input}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                />
              </div>
            </div>
          )}
          <div className={styles.submit_row}>
            {showRegister ? (
              <>
                <button
                  type="button"
                  className={`${styles.submit} ${styles.submit_login}`}
                  onClick={() => setShowRegister(false)}
                >
                  <span className={styles.submit_label}>LOGIN</span>
                  <div className={`${styles.submit_face} ${styles.submit_face_play}`} />
                </button>
                <button type="submit" className={`${styles.submit} ${styles.submit_reg}`}>
                  <span className={styles.submit_label}>
                    <span className={`${styles.submit_indicator} ${email.length >= 3 && password.length >= 8 && confirmPassword && inviteCode ? styles.submit_indicator_active : ""}`} />
                    REGISTER
                  </span>
                  <div className={`${styles.submit_face} ${styles.submit_face_rec}`} />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`${styles.submit} ${styles.submit_reg}`}
                  onClick={() => setShowRegister(true)}
                >
                  <span className={styles.submit_label}>REGISTER</span>
                  <div className={`${styles.submit_face} ${styles.submit_face_rec}`} />
                </button>
                <button type="submit" className={`${styles.submit} ${styles.submit_login}`}>
                  <span className={styles.submit_label}>
                    <span className={`${styles.submit_indicator} ${email.length >= 3 && password.length >= 8 ? styles.submit_indicator_active : ""}`} />
                    LOGIN
                  </span>
                  <div className={`${styles.submit_face} ${styles.submit_face_play}`} />
                </button>
              </>
            )}
          </div>
        </form>
      </div>
      <a href="mailto:ani@weirdinsi.de" className={styles.marquee}>
        <span className={styles.marquee_inner}>
          {MARQUEE_TEXT.repeat(4)}
        </span>
      </a>
    </div>
  );
}
