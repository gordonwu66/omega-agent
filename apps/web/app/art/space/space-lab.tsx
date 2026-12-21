"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { Eclipse, Horizon, Orrery, Saturn } from "@/art";
import styles from "./space.module.css";

const TINTS = [
  { name: "Silver", value: "#dfe9f5" },
  { name: "Phosphor", value: "#b8ffcf" },
  { name: "Amber", value: "#ffd39a" },
  { name: "Ice", value: "#a9d6ff" },
] as const;

type StudyProps = {
  index: string;
  name: string;
  caption: string;
  ratio: string;
  hint?: string;
  children: ReactNode;
};

function Study({ index, name, caption, ratio, hint, children }: StudyProps) {
  return (
    <section className={styles.study} style={{ aspectRatio: ratio }}>
      <div className={styles.fill}>{children}</div>
      <div className={styles.badge}>
        <span className={styles.idx}>{index}</span>
        <span className={styles.name}>{name}</span>
      </div>
      <div className={styles.caption}>{caption}</div>
      {hint ? <div className={styles.hint}>{hint}</div> : null}
    </section>
  );
}

export function SpaceLab() {
  const [tint, setTint] = useState<string>(TINTS[0].value);

  return (
    <>
      <div className={styles.controls}>
        <span className={styles.controlsLabel}>Tint</span>
        {TINTS.map((t) => (
          <button
            key={t.name}
            type="button"
            className={styles.swatch}
            data-active={tint === t.value}
            onClick={() => setTint(t.value)}
          >
            <span className={styles.dot} style={{ background: t.value }} />
            {t.name}
          </button>
        ))}
      </div>

      <div className={styles.stack}>
        <Study
          index="A"
          name="saturn-slanted.asc"
          caption="24° axial tilt · −22° roll · continuous rotation"
          ratio="21 / 9"
        >
          <Saturn
            cell={14}
            tint={tint}
            ariaLabel="A slanted ASCII Saturn rotating on its axis"
          />
        </Study>

        <Study
          index="B"
          name="eclipse.asc"
          caption="near-total · photosphere crescent · compact corona"
          ratio="16 / 9"
        >
          <Eclipse cell={14} tint={tint} />
        </Study>
      </div>

      <p className={styles.sectionLabel}>Other directions</p>
      <div className={styles.minorGrid}>
        <Study
          index="C"
          name="orrery.asc"
          caption="four tilted orbits · transits"
          ratio="16 / 10"
        >
          <Orrery cell={12} tint={tint} />
        </Study>
        <Study
          index="D"
          name="horizon.asc"
          caption="planetrise · cratered ridge"
          ratio="16 / 10"
        >
          <Horizon cell={12} tint={tint} />
        </Study>
      </div>
    </>
  );
}
