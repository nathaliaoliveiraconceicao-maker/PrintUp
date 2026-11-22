import type { MetadataRoute } from "next";

/** Permite instalar o PrintUp como aplicativo (Chrome/Edge: menu → "Instalar PrintUp"; celular: "Adicionar à tela inicial"). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "PrintUp — precificação e produção 3D",
    short_name: "PrintUp",
    description: "Precifique, orce, produza e acompanhe suas impressões 3D.",
    lang: "pt-BR",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#f2f3f5",
    theme_color: "#1c1f24",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
