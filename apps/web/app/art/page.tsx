import type { Metadata } from "next";
import Link from "next/link";
import { Orbital, Pulse, Rain, SaturnMono, Terrain, Torus } from "@/art";
import styles from "./art.module.css";

export const metadata: Metadata = {
  title: "ASCII Lab · Omega",
  description:
    "Standalone animated ASCII art assets for the Omega web app: canvas, typed arrays, no dependencies.",
};

type TileProps = {
  index: string;
  name: string;
  caption: string;
  className?: string;
  hint?: string;
  children: React.ReactNode;
};

function Tile({
  index,
  name,
  caption,
  className,
  hint,
  children,
}: TileProps) {
  return (
    <div className={`${styles.frame} ${className ?? ""}`}>
      <div className={styles.fill}>{children}</div>
      <div className={styles.badge}>
        <span className={styles.idx}>{index}</span>
        <span className={styles.name}>{name}</span>
      </div>
      <div className={styles.caption}>{caption}</div>
      {hint ? <div className={styles.hint}>{hint}</div> : null}
    </div>
  );
}

export default function ArtPage() {
  return (
    <main className={styles.page}>
      <nav className={styles.top}>
        <span className={styles.brand}>Omega / ASCII Lab</span>
        <Link href="/" className={styles.back}>
          ← back to omega
        </Link>
      </nav>

      <header>
        <p className={styles.eyebrow}>Standalone React assets</p>
        <h1 className={styles.title}>Terminal artifacts.</h1>
        <p className={styles.lede}>
          Six ASCII animations for React. Each draws its own character grid on
          a single canvas and pauses when it leaves the screen.
        </p>
      </header>

      <section aria-label="Featured piece">
        <Tile
          index="00"
          name="saturn.asc"
          caption="26° tilt · 20 s rotation"
          className={`${styles.hero} ${styles.saturn}`}
        >
          <SaturnMono />
        </Tile>
      </section>

      <p className={styles.sectionLabel}>Pieces</p>

      <section className={styles.grid} aria-label="ASCII pieces">
        <Tile
          index="01"
          name="rain.asc"
          caption="exponential decay trails · 70-glyph charset"
          className={styles.tile}
        >
          <Rain cell={13} />
        </Tile>

        <Tile
          index="02"
          name="orbital.asc"
          caption="wireframe globe · three orbits · travelling electrons"
          className={styles.tile}
        >
          <Orbital cell={13} />
        </Tile>

        <Tile
          index="03"
          name="terrain.asc"
          caption="perspective wireframe landscape · twinkling star field"
          className={styles.tile}
        >
          <Terrain cell={13} />
        </Tile>

        <Tile
          index="04"
          name="pulse.asc"
          caption="expanding wavefronts on a 2-cell lattice"
          hint="move pointer →"
          className={styles.tile}
        >
          <Pulse cell={13} interactive />
        </Tile>

        <Tile
          index="05"
          name="torus.asc"
          caption="z-buffered 3D donut · Lambert shading · 11-step ramp"
          className={`${styles.hero} ${styles.wide}`}
        >
          <Torus cell={16} speed={1} />
        </Tile>
      </section>

      <footer className={styles.footer}>
        <p>
          With reduced motion enabled, each canvas shows a still frame.
          Source in <code>apps/web/art</code>.
        </p>
        <p className={styles.footerLink}>
          <Link href="/art/space">Space studies →</Link>
        </p>
      </footer>
    </main>
  );
}
