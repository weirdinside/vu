import { useState, useRef, useCallback } from "react";
import styles from "./Knob.module.css";

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;
const STEPS = 10;
const SIZE = 100;
const C = SIZE / 2;
const OUTER_R = 48;
const TICK_OUTER = OUTER_R - 1;
const TICK_MAJOR_LEN = 7;
const TICK_MINOR_LEN = 4;
const LABEL_R = OUTER_R - 14;

interface KnobProps {
  defaultValue?: number;
  onChange?: (value: number) => void;
}

export default function Knob({ defaultValue = 5, onChange }: KnobProps) {
  const [angle, setAngle] = useState(
    MIN_ANGLE + (defaultValue / STEPS) * (MAX_ANGLE - MIN_ANGLE)
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const prevPointerAngle = useRef(0);
  const knobAngle = useRef(angle);

  const getPointerAngle = useCallback((e: PointerEvent | React.PointerEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI);
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      dragging.current = true;
      prevPointerAngle.current = getPointerAngle(e);
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    },
    [getPointerAngle]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      const current = getPointerAngle(e);
      let delta = current - prevPointerAngle.current;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      prevPointerAngle.current = current;

      const prev = knobAngle.current;
      const next = prev + delta;

      if (prev <= MAX_ANGLE && next > MAX_ANGLE) {
        knobAngle.current = MAX_ANGLE;
      } else if (prev >= MIN_ANGLE && next < MIN_ANGLE) {
        knobAngle.current = MIN_ANGLE;
      } else if (next >= MIN_ANGLE && next <= MAX_ANGLE) {
        knobAngle.current = next;
      } else {
        return;
      }

      setAngle(knobAngle.current);
      const value = ((knobAngle.current - MIN_ANGLE) / (MAX_ANGLE - MIN_ANGLE)) * STEPS;
      onChange?.(Math.round(value * 10) / 10);
    },
    [getPointerAngle, onChange]
  );

  const onPointerUp = useCallback(() => {
    dragging.current = false;
  }, []);

  const ticks = [];
  for (let i = 0; i <= STEPS * 2; i++) {
    const tickAngle = MIN_ANGLE + (i / (STEPS * 2)) * (MAX_ANGLE - MIN_ANGLE);
    const rad = ((tickAngle - 90) * Math.PI) / 180;
    const isMajor = i % 2 === 0;
    const len = isMajor ? TICK_MAJOR_LEN : TICK_MINOR_LEN;
    const x1 = C + Math.cos(rad) * TICK_OUTER;
    const y1 = C + Math.sin(rad) * TICK_OUTER;
    const x2 = C + Math.cos(rad) * (TICK_OUTER - len);
    const y2 = C + Math.sin(rad) * (TICK_OUTER - len);

    ticks.push(
      <line
        key={`t${i}`}
        x1={x1} y1={y1} x2={x2} y2={y2}
        stroke={isMajor ? "#222" : "#444"}
        strokeWidth={isMajor ? 1.2 : 0.7}
      />
    );

    if (isMajor) {
      const lx = C + Math.cos(rad) * LABEL_R;
      const ly = C + Math.sin(rad) * LABEL_R;
      ticks.push(
        <text
          key={`l${i}`}
          x={lx} y={ly}
          textAnchor="middle"
          dominantBaseline="central"
          fill="#222"
          fontSize="7"
          fontFamily="Helvetica, Arial, sans-serif"
          fontWeight="600"
          transform={`rotate(${tickAngle}, ${lx}, ${ly})`}
        >
          {i / 2}
        </text>
      );
    }
  }

  const shimmer = angle * 0.08;
  const gradient = `conic-gradient(
    from ${shimmer}deg at 50% 50%,
    #9a9590 0deg,
    #d6d0c4 25deg,
    #c4bfb8 50deg,
    #7a7570 80deg,
    #b8c0cc 120deg,
    #e2dcd0 155deg,
    #c8b890 180deg,
    #a09a90 210deg,
    #8a9aac 250deg,
    #d0ccc2 285deg,
    #bab098 320deg,
    #9a9590 360deg
  )`;

  return (
    <div className={styles.knob_container}>
      <div className={styles.pointer} />
      <div
        className={styles.knob_wrap}
        ref={wrapRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className={styles.ring_bg}>
          <div className={styles.ring_gradient} style={{ background: gradient }} />
          <div className={styles.ring_texture} style={{ transform: `rotate(${angle}deg)` }} />
        </div>
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className={styles.scale_svg}
          style={{ transform: `rotate(${angle}deg)` }}
        >
          {ticks}
        </svg>

        <div className={styles.cap_outer}>
          <div className={styles.cap}>
            <div className={styles.cap_bg} style={{ background: gradient }} />
            <div className={styles.cap_texture} style={{ transform: `rotate(${angle}deg)` }} />
            <div className={styles.cap_shine} />
          </div>
        </div>
      </div>
    </div>
  );
}
