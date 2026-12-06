import type { Metadata } from "next";

export const metadata: Metadata = {
  icons: { icon: "/showcase/potato.svg" },
};

export default function SpongeLayout({ children }: { children: React.ReactNode }) {
  return children;
}
