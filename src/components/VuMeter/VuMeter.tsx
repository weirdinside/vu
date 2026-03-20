import styles from "./VuMeter.module.css";

import lvl_blk from "/images/vu_meter_black.svg";
import lvl_red from "/images/vu_meter_red.svg";

interface VuMeterProps {
  needleDeg: number;
  peakThreshold?: number;
  light?: boolean;
  className?: string;
  onPointerDown?: () => void;
}

const MIN_DEG = 55;
const MAX_DEG = 120;

export default function VuMeter({ needleDeg, peakThreshold = 90, light, className, onPointerDown }: VuMeterProps) {
  return (
    <div className={`${styles.vu_meter} ${light ? styles.light : ""} ${className || ""}`} onPointerDown={onPointerDown}>
      <div className={styles.vu_meter_bg}>
        <p className={styles.plus}>+</p>
        <p className={styles.minus}>-</p>
        <div className={styles.peak_ind}>
          <div
            className={`${styles.indicator} ${needleDeg >= peakThreshold ? styles.indicator_active : ""}`}
          />
          <p className={styles.peak_text}>PEAK</p>
        </div>
        <p className={styles.teac_text}>PORPOISE</p>
        <p className={styles.date_text}>
          {new Date()
            .toLocaleDateString("en-US", {
              month: "2-digit",
              day: "2-digit",
              year: "numeric",
            })
            .replace(/\//g, "")}
        </p>
        <div className={styles.vu_meter_lvl}>
          <img className={styles.vu_meter_lvl_black} src={lvl_blk} />
          <img className={styles.vu_meter_lvl_red} src={lvl_red} />
        </div>
        <hr
          className={styles.hr}
          style={{
            rotate: `${needleDeg}deg`,
            filter: `drop-shadow(3px ${((needleDeg - (MIN_DEG + MAX_DEG) / 2) / ((MAX_DEG - MIN_DEG) / 2)) * 4}px 3px #00000082)`,
          }}
        />
        <p className={styles.vu_text}>VU</p>
        <div className={styles.glass_overlay} />
      </div>
    </div>
  );
}
