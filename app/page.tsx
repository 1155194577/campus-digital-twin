import type { Metadata } from "next";
import LandingPage from "@/components/landing";

export const metadata: Metadata = {
  title: "meshPotato | 3D engineering and spatial technology",
  description: "Explore meshPotato’s work in 3D modeling, fabrication, topology optimization, sustainable materials, GIS and digital twins.",
  icons: { icon: "/showcase/potato.svg" },
};

export default function Home() {
  return <LandingPage />;
}
