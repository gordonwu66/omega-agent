import { redirect } from "next/navigation";

/** Legacy route — the thread index now lives at /threads/all. */
export default function ThreadsPage() {
  redirect("/threads/all");
}
