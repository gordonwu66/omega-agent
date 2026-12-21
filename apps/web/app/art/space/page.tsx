import type { Metadata } from "next";
import Link from "next/link";
import { BlackHole, Galaxy, InfinityKnot, SaturnMono } from "@/art";
import { SpaceLab } from "./space-lab";
import styles from "./space.module.css";

export const metadata: Metadata = {
  title: "Space studies · ASCII Lab",
  description:
    "Compare monochrome ASCII animations at chat size and explore larger space studies.",
};

const welcomeStudies = [
  { label: "Default", name: "Saturn", Piece: SaturnMono },
  { label: "01", name: "Black hole", Piece: BlackHole },
  { label: "02", name: "Galaxy", Piece: Galaxy },
  { label: "03", name: "Infinity knot", Piece: InfinityKnot },
];

export default function SpacePage() {
  return (
    <main className={styles.page}>
      <nav className={styles.top}>
        <span className={styles.brand}>Omega / ASCII Lab</span>
        <Link href="/art" className={styles.back}>
          ← all pieces
        </Link>
      </nav>

      <header>
        <p className={styles.eyebrow}>Procedural · monochrome</p>
        <h1 className={styles.title}>Space studies.</h1>
        <p className={styles.lede}>
          Choose Saturn, Black Hole, or Galaxy in <Link href="/settings" className="underline">Settings</Link>.
          All four studies use a 308 × 179 px canvas, 6 px type, and a 20-second loop.
        </p>
      </header>

      <section className={styles.welcomeGrid} aria-label="Chat welcome studies">
        {welcomeStudies.map(({ label, name, Piece }) => (
          <figure className={styles.welcomeStudy} key={name}>
            <Piece
              cell={6}
              style={{ maxWidth: 308, aspectRatio: "308 / 179", height: "auto" }}
            />
            <figcaption>
              <span className={styles.idx}>{label}</span>
              {name}
            </figcaption>
          </figure>
        ))}
      </section>

      <h2 className={styles.sectionLabel}>Large studies</h2>
      <SpaceLab />

      <footer className={styles.footer}>
        <p>
          Each study is a self-contained scene under{" "}
          <code>apps/web/art/pieces/scenes</code>. With reduced motion enabled,
          each canvas shows a still frame.
        </p>
      </footer>
    </main>
  );
}
